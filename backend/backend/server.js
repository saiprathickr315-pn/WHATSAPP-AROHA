const express = require('express');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');
const WhatsAppManager = require('./whatsapp');

const app = express();
const PORT = process.env.PORT || 3001;

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '../frontend/public')));

// File upload setup (memory storage for RAM efficiency)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 16 * 1024 * 1024 } // 16MB max
});

// In-memory store (no DB needed)
const accounts = {}; // { accountId: { id, name, phone, apiKey, status, qr, messages, webhookUrl } }
const manager = new WhatsAppManager(accounts);

// ─── HEALTH CHECK ──────────────────────────────────────────────────────────────
app.get('/ping', (req, res) => res.json({ ok: true }));

// ─── FRONTEND ROUTES ───────────────────────────────────────────────────────────
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '../frontend/public/index.html'));
});

// ─── ACCOUNT MANAGEMENT ────────────────────────────────────────────────────────

// List all accounts
app.get('/api/accounts', (req, res) => {
  const list = Object.values(accounts).map(a => ({
    id: a.id,
    name: a.name,
    phone: a.phone,
    apiKey: a.apiKey,
    status: a.status,
    qr: a.status === 'qr_pending' ? a.qr : null,
    webhookUrl: a.webhookUrl || null,
    messageCount: a.messages ? a.messages.length : 0
  }));
  res.json(list);
});

// Add new account (max 5)
app.post('/api/accounts', (req, res) => {
  const count = Object.keys(accounts).length;
  if (count >= 5) {
    return res.status(400).json({ error: 'Maximum 5 accounts allowed' });
  }
  const { name, webhookUrl } = req.body;
  if (!name) return res.status(400).json({ error: 'Name is required' });

  const id = uuidv4();
  const apiKey = 'wag_' + uuidv4().replace(/-/g, '');

  accounts[id] = {
    id,
    name,
    phone: null,
    apiKey,
    status: 'initializing',
    qr: null,
    sock: null,
    messages: [],
    webhookUrl: webhookUrl || null
  };

  // Start WhatsApp connection
  manager.connect(id);

  res.json({ id, name, apiKey, status: 'initializing' });
});

// Delete account
app.delete('/api/accounts/:id', (req, res) => {
  const { id } = req.params;
  if (!accounts[id]) return res.status(404).json({ error: 'Account not found' });
  manager.disconnect(id);
  delete accounts[id];
  res.json({ ok: true });
});

// Get QR for account
app.get('/api/accounts/:id/qr', (req, res) => {
  const acc = accounts[req.params.id];
  if (!acc) return res.status(404).json({ error: 'Account not found' });
  res.json({ status: acc.status, qr: acc.qr || null });
});

// Regenerate / reconnect
app.post('/api/accounts/:id/reconnect', (req, res) => {
  const { id } = req.params;
  if (!accounts[id]) return res.status(404).json({ error: 'Account not found' });
  manager.disconnect(id);
  accounts[id].status = 'initializing';
  accounts[id].qr = null;
  manager.connect(id);
  res.json({ ok: true });
});

// Set / update webhook URL for an account (leave blank in body to remove it)
app.post('/api/accounts/:id/webhook', (req, res) => {
  const acc = accounts[req.params.id];
  if (!acc) return res.status(404).json({ error: 'Account not found' });
  const { webhookUrl } = req.body;
  acc.webhookUrl = webhookUrl || null;
  res.json({ ok: true, webhookUrl: acc.webhookUrl });
});

// ─── SEND API (authenticated by API key) ───────────────────────────────────────

function resolveAccount(req, res) {
  const apiKey = req.headers['x-api-key'] || req.query.apiKey;
  if (!apiKey) {
    res.status(401).json({ error: 'Missing API key. Send X-Api-Key header.' });
    return null;
  }
  const acc = Object.values(accounts).find(a => a.apiKey === apiKey);
  if (!acc) {
    res.status(401).json({ error: 'Invalid API key' });
    return null;
  }
  return acc;
}

function requireConnected(acc, res) {
  if (acc.status !== 'connected') {
    res.status(503).json({ error: `Account not connected. Status: ${acc.status}` });
    return false;
  }
  return true;
}

// Send text message
app.post('/api/send/text', async (req, res) => {
  const acc = resolveAccount(req, res);
  if (!acc) return;
  if (!requireConnected(acc, res)) return;

  const { to, message } = req.body;
  if (!to || !message) return res.status(400).json({ error: 'to and message are required' });

  try {
    const jid = formatJid(to);
    await acc.sock.sendMessage(jid, { text: message });
    res.json({ ok: true, to: jid });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Send image
app.post('/api/send/image', upload.single('image'), async (req, res) => {
  const acc = resolveAccount(req, res);
  if (!acc) return;
  if (!requireConnected(acc, res)) return;

  const { to, caption } = req.body;
  if (!to) return res.status(400).json({ error: 'to is required' });
  if (!req.file) return res.status(400).json({ error: 'image file is required' });

  try {
    const jid = formatJid(to);
    await acc.sock.sendMessage(jid, {
      image: req.file.buffer,
      caption: caption || '',
      mimetype: req.file.mimetype
    });
    res.json({ ok: true, to: jid });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Send document
app.post('/api/send/document', upload.single('file'), async (req, res) => {
  const acc = resolveAccount(req, res);
  if (!acc) return;
  if (!requireConnected(acc, res)) return;

  const { to, filename, caption } = req.body;
  if (!to) return res.status(400).json({ error: 'to is required' });
  if (!req.file) return res.status(400).json({ error: 'file is required' });

  try {
    const jid = formatJid(to);
    await acc.sock.sendMessage(jid, {
      document: req.file.buffer,
      mimetype: req.file.mimetype,
      fileName: filename || req.file.originalname,
      caption: caption || ''
    });
    res.json({ ok: true, to: jid });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Send button message
app.post('/api/send/buttons', async (req, res) => {
  const acc = resolveAccount(req, res);
  if (!acc) return;
  if (!requireConnected(acc, res)) return;

  const { to, text, footer, buttons } = req.body;
  if (!to || !text || !buttons) return res.status(400).json({ error: 'to, text, and buttons are required' });

  try {
    const jid = formatJid(to);
    const buttonList = buttons.map((b, i) => ({
      buttonId: `btn_${i}`,
      buttonText: { displayText: b },
      type: 1
    }));
    await acc.sock.sendMessage(jid, {
      text,
      footer: footer || '',
      buttons: buttonList,
      headerType: 1
    });
    res.json({ ok: true, to: jid });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── RECEIVE API (authenticated by API key) ────────────────────────────────────

// Get received messages. Supports ?since=<timestamp ms> and ?limit=<n>
app.get('/api/messages', (req, res) => {
  const acc = resolveAccount(req, res);
  if (!acc) return;

  let msgs = acc.messages || [];

  const since = req.query.since ? Number(req.query.since) : null;
  if (since) msgs = msgs.filter(m => m.timestamp > since);

  const limit = req.query.limit ? Number(req.query.limit) : null;
  if (limit) msgs = msgs.slice(-limit);

  res.json({ count: msgs.length, messages: msgs });
});

// Clear stored messages (e.g. after you've pulled/consumed them)
app.delete('/api/messages', (req, res) => {
  const acc = resolveAccount(req, res);
  if (!acc) return;

  acc.messages = [];
  res.json({ ok: true });
});

// ─── HELPERS ───────────────────────────────────────────────────────────────────
function formatJid(to) {
  // If a full JID was already passed in (e.g. "53103160258795@lid" for a
  // privacy-masked contact), use it exactly as-is — do NOT force it onto
  // @s.whatsapp.net, or the message silently goes nowhere.
  if (typeof to === 'string' && to.includes('@')) {
    return to;
  }
  // Otherwise treat it as a plain phone number.
  let num = to.replace(/[^0-9]/g, '');
  return `${num}@s.whatsapp.net`;
}

// ─── START ─────────────────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`✅ WhatsApp Gateway running on port ${PORT}`);
});