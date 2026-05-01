# 🇮🇹 Italy Visa Checker — Railway Deployment

Checks the Italian Embassy portal every 30 minutes, WhatsApps you when a slot opens, and auto-books it.

## Deploy to Railway (5 minutes)

### Step 1 — Push to GitHub
Push this folder to a new GitHub repository.

### Step 2 — Create Railway project
1. Go to [railway.app](https://railway.app) → New Project
2. Choose **Deploy from GitHub repo**
3. Select your repository
4. Railway auto-detects Node.js — no framework selection needed

### Step 3 — Add environment variables
In Railway dashboard → your service → **Variables** tab, add:

| Variable | Value |
|----------|-------|
| `ITALY_USERNAME` | `kawemekowa@yahoo.com` |
| `ITALY_PASSWORD` | your portal password |
| `TWILIO_ACCOUNT_SID` | from Twilio Console |
| `TWILIO_AUTH_TOKEN` | from Twilio Console |
| `TWILIO_WHATSAPP_FROM` | `+14155238886` (sandbox) |
| `WHATSAPP_TO` | `+260978087633` |
| `AUTO_BOOK` | `true` |

### Step 4 — Deploy
Railway deploys automatically. The service starts, runs a check immediately, then every 30 minutes.

---

## Twilio WhatsApp Setup
1. Sign up free at [twilio.com](https://twilio.com)
2. Go to **Messaging → Try it out → Send a WhatsApp message**
3. From +260978087633, text `join <their-word>` to the sandbox number
4. Copy your Account SID, Auth Token, and sandbox number

---

## Monitoring
- Railway dashboard → your service → **Logs** tab
- You'll see each check logged with timestamps
- WhatsApp messages for: slot found, booking confirmed, errors

## Cost on $5 Railway plan
A lightweight Node.js process with Chromium launching every 30 min uses well under $1/month.
