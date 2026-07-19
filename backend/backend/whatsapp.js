const {
  default: makeWASocket,
  DisconnectReason,
  useMultiFileAuthState,
  makeCacheableSignalKeyStore,
  fetchLatestBaileysVersion
} = require('@whiskeysockets/baileys');
const qrcode = require('qrcode');
const pino = require('pino');
const fs = require('fs');
const path = require('path');

const AUTH_DIR = path.join(__dirname, 'sessions');
if (!fs.existsSync(AUTH_DIR)) fs.mkdirSync(AUTH_DIR, { recursive: true });

// Silent logger to save RAM
const silentLogger = pino({ level: 'silent' });

// Max number of incoming messages kept in memory per account
const MAX_MESSAGES = 200;

class WhatsAppManager {
  constructor(accounts) {
    this.accounts = accounts;
  }

  async connect(id) {
    const acc = this.accounts[id];
    if (!acc) return;

    // Make sure the message buffer exists
    if (!Array.isArray(acc.messages)) acc.messages = [];

    const sessionDir = path.join(AUTH_DIR, id);
    if (!fs.existsSync(sessionDir)) fs.mkdirSync(sessionDir, { recursive: true });

    try {
      const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
      const { version } = await fetchLatestBaileysVersion();

      const sock = makeWASocket({
        version,
        logger: silentLogger,
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, silentLogger)
        },
        printQRInTerminal: false,
        browser: ['WhatsApp Gateway', 'Chrome', '120.0.0'],
        generateHighQualityLinkPreview: false,
        syncFullHistory: false,
        markOnlineOnConnect: false // saves resources
      });

      acc.sock = sock;

      // QR Code event
      sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          try {
            const qrDataUrl = await qrcode.toDataURL(qr);
            acc.qr = qrDataUrl;
            acc.status = 'qr_pending';
            console.log(`[${acc.name}] QR ready`);
          } catch (e) {
            console.error('QR gen error:', e);
          }
        }

        if (connection === 'close') {
          const code = lastDisconnect?.error?.output?.statusCode;
          const shouldReconnect = code !== DisconnectReason.loggedOut;

          acc.status = 'disconnected';
          acc.sock = null;
          console.log(`[${acc.name}] Disconnected. Code: ${code}. Reconnect: ${shouldReconnect}`);

          if (shouldReconnect) {
            setTimeout(() => this.connect(id), 5000);
          } else {
            // Logged out — clear session
            acc.status = 'logged_out';
            fs.rmSync(sessionDir, { recursive: true, force: true });
          }
        }

        if (connection === 'open') {
          acc.status = 'connected';
          acc.qr = null;
          acc.phone = sock.user?.id?.split(':')[0] || null;
          console.log(`[${acc.name}] Connected! Phone: ${acc.phone}`);
        }
      });

      // Save credentials on update
      sock.ev.on('creds.update', saveCreds);

      // ─── INCOMING MESSAGES ─────────────────────────────────────────────
      sock.ev.on('messages.upsert', async (m) => {
        // 'notify' = new messages arriving in real time (ignore history syncs / own reads)
        if (m.type !== 'notify') return;

        for (const msg of m.messages) {
          if (!msg.message) continue; // e.g. reactions/protocol messages with no content
          if (msg.key.fromMe) continue; // skip messages you sent yourself

          const parsed = this._parseMessage(msg);
          if (!parsed) continue;

          acc.messages.push(parsed);
          if (acc.messages.length > MAX_MESSAGES) {
            acc.messages.splice(0, acc.messages.length - MAX_MESSAGES);
          }

          console.log(`[${acc.name}] Message from ${parsed.from}: ${parsed.text || '(' + parsed.type + ')'}`);

          // Optional webhook forwarding, if the account was created with one
          if (acc.webhookUrl) {
            this._forwardToWebhook(acc.webhookUrl, { accountId: id, ...parsed }).catch((e) => {
              console.error(`[${acc.name}] Webhook forward failed:`, e.message);
            });
          }
        }
      });

    } catch (err) {
      console.error(`[${id}] Connection error:`, err.message);
      acc.status = 'error';
      setTimeout(() => this.connect(id), 10000);
    }
  }

  // Extracts a simple, uniform shape out of Baileys' many message types
  _parseMessage(msg) {
    const content = msg.message;
    if (!content) return null;

    // Unwrap ephemeral / viewOnce wrappers
    const inner = content.ephemeralMessage?.message
      || content.viewOnceMessage?.message
      || content.viewOnceMessageV2?.message
      || content;

    let type = Object.keys(inner)[0] || 'unknown';
    let text = null;

    if (inner.conversation) {
      text = inner.conversation;
      type = 'text';
    } else if (inner.extendedTextMessage) {
      text = inner.extendedTextMessage.text;
      type = 'text';
    } else if (inner.imageMessage) {
      text = inner.imageMessage.caption || null;
      type = 'image';
    } else if (inner.videoMessage) {
      text = inner.videoMessage.caption || null;
      type = 'video';
    } else if (inner.documentMessage) {
      text = inner.documentMessage.caption || inner.documentMessage.fileName || null;
      type = 'document';
    } else if (inner.audioMessage) {
      type = 'audio';
    } else if (inner.buttonsResponseMessage) {
      text = inner.buttonsResponseMessage.selectedDisplayText || null;
      type = 'button_reply';
    } else if (inner.listResponseMessage) {
      text = inner.listResponseMessage.title || null;
      type = 'list_reply';
    } else if (inner.stickerMessage) {
      type = 'sticker';
    } else if (inner.reactionMessage) {
      // Reactions arrive as their own message; skip storing these as "messages"
      return null;
    }

    const jid = msg.key.remoteJid || '';
    const phone = jid.split('@')[0];

    return {
      id: msg.key.id,
      from: phone,
      jid,
      pushName: msg.pushName || null,
      type,
      text,
      timestamp: msg.messageTimestamp
        ? Number(msg.messageTimestamp) * 1000
        : Date.now()
    };
  }

  async _forwardToWebhook(url, payload) {
    // Uses global fetch (Node 18+)
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  }

  disconnect(id) {
    const acc = this.accounts[id];
    if (acc?.sock) {
      try {
        acc.sock.end();
      } catch (e) {}
      acc.sock = null;
    }
    acc.status = 'disconnected';
  }
}

module.exports = WhatsAppManager;