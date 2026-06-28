# WhatsApp Gateway

Multi-account WhatsApp API gateway built with Baileys + Express. Supports up to 5 accounts, each with their own API key.

## Features
- 🔑 Up to 5 WhatsApp accounts, each with a unique API key
- 📱 QR code scanning via web dashboard
- 💬 Send text, images, documents, and button messages
- 🚀 RAM-optimised with Baileys (no browser needed)
- 🌐 Built-in frontend dashboard

---

## Deploy on Render (Free)

### 1. Push to GitHub
```bash
git init
git add .
git commit -m "initial commit"
git remote add origin https://github.com/YOUR_USERNAME/whatsapp-gateway.git
git push -u origin main
```

### 2. Deploy on Render
1. Go to https://render.com → New → Web Service
2. Connect your GitHub repo
3. Set these values:
   - **Build Command:** `cd backend && npm install`
   - **Start Command:** `node backend/server.js`
   - **Instance type:** Free
4. Click "Create Web Service"

### 3. Keep Alive (prevent sleeping)
1. Go to https://uptimerobot.com → Add Monitor
2. Type: HTTP(s)
3. URL: `https://YOUR-APP.onrender.com/ping`
4. Interval: 5 minutes

---

## Local Development
```bash
cd backend
npm install
node server.js
```
Open http://localhost:3001

---

## API Usage

All send endpoints require the `X-Api-Key` header.

### Send Text
```bash
curl -X POST https://YOUR-APP.onrender.com/api/send/text \
  -H "Content-Type: application/json" \
  -H "X-Api-Key: wag_YOUR_KEY" \
  -d '{"to": "919876543210", "message": "Hello!"}'
```

### Send Image
```bash
curl -X POST https://YOUR-APP.onrender.com/api/send/image \
  -H "X-Api-Key: wag_YOUR_KEY" \
  -F "to=919876543210" \
  -F "image=@/path/to/image.jpg" \
  -F "caption=Check this out!"
```

### Send Document
```bash
curl -X POST https://YOUR-APP.onrender.com/api/send/document \
  -H "X-Api-Key: wag_YOUR_KEY" \
  -F "to=919876543210" \
  -F "file=@/path/to/report.pdf" \
  -F "filename=report.pdf"
```

### Send Buttons
```bash
curl -X POST https://YOUR-APP.onrender.com/api/send/buttons \
  -H "Content-Type: application/json" \
  -H "X-Api-Key: wag_YOUR_KEY" \
  -d '{"to": "919876543210", "text": "Choose:", "buttons": ["Yes", "No", "Maybe"]}'
```

---

## ⚠️ Notes
- WhatsApp sessions are stored in `backend/sessions/` — these are lost on Render free tier restarts
- After each Render restart, you'll need to re-scan the QR code
- To persist sessions, consider adding MongoDB or Redis (free tiers available)
- Phone numbers should include country code without + (e.g. 919876543210 for India)
