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

class WhatsAppManager {
  constructor(accounts) {
    this.accounts = accounts;
  }

  async connect(id) {
    const acc = this.accounts[id];
    if (!acc) return;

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

    } catch (err) {
      console.error(`[${id}] Connection error:`, err.message);
      acc.status = 'error';
      setTimeout(() => this.connect(id), 10000);
    }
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
