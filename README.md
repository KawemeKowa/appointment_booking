# 🇮🇹 Italy Visa Appointment Checker

Automated bot that checks the Italian Embassy portal (prenotami.esteri.it) every 30 minutes for available visa appointment slots before **May 14, 2026**, and notifies you via **WhatsApp**. If a slot is found, it can also automatically book it.

## How It Works

Every 30 minutes, the bot:
1. Logs into the Prenotami portal with your credentials
2. Opens the visa appointment calendar
3. Scans for **green (available)** dates in the range **May 5–14**
4. If found → sends a WhatsApp message to you
5. If `AUTO_BOOK=true` → fills the form and books automatically
6. Sends a confirmation WhatsApp when done

---

## Prerequisites

1. **Vercel Pro account** — Free Hobby plan only supports daily crons. Pro allows `*/30 * * * *` (every 30 mins). Cost: ~$20/month. *(Alternatively, see [Free Alternative](#free-alternative) below.)*
2. **Twilio account** — For WhatsApp messages. Free trial gives ~$15 credit.
3. **Node.js 18+** — For local testing only.

---

## Setup: Twilio WhatsApp (5 minutes)

1. Go to [twilio.com](https://www.twilio.com) → Sign Up (free)
2. In your Twilio Console, go to **Messaging → Try it out → Send a WhatsApp message**
3. Follow the instructions: text `join <sandbox-word>` from **+260978087633** to the sandbox number
4. Note down:
   - **Account SID** (starts with `AC`)
   - **Auth Token**
   - **Sandbox Number** (usually `+14155238886`)

---

## Deploy to Vercel

### Option A: Deploy via Vercel CLI

```bash
# 1. Clone / download this project
cd italy-visa-checker

# 2. Install Vercel CLI
npm install -g vercel

# 3. Deploy
vercel

# 4. Set environment variables (run each line)
vercel env add ITALY_USERNAME
vercel env add ITALY_PASSWORD
vercel env add TWILIO_ACCOUNT_SID
vercel env add TWILIO_AUTH_TOKEN
vercel env add TWILIO_WHATSAPP_FROM
vercel env add WHATSAPP_TO
vercel env add CRON_SECRET
vercel env add AUTO_BOOK

# 5. Redeploy to apply env vars
vercel --prod
```

### Option B: Deploy via GitHub + Vercel Dashboard

1. Push this folder to a GitHub repository
2. Go to [vercel.com](https://vercel.com) → New Project → Import your repo
3. In **Project Settings → Environment Variables**, add all variables from `.env.example`
4. Deploy

### Environment Variables

| Variable | Value | Example |
|----------|-------|---------|
| `ITALY_USERNAME` | Your portal email | `kawemekowa@yahoo.com` |
| `ITALY_PASSWORD` | Your portal password | `Donchuchu14` |
| `TWILIO_ACCOUNT_SID` | From Twilio Console | `ACxxxxxxxx...` |
| `TWILIO_AUTH_TOKEN` | From Twilio Console | `your_token` |
| `TWILIO_WHATSAPP_FROM` | Twilio sandbox number | `+14155238886` |
| `WHATSAPP_TO` | Your WhatsApp number | `+260978087633` |
| `CRON_SECRET` | Any random string | `abc123xyz` |
| `AUTO_BOOK` | Auto-book when slot found | `true` or `false` |

> ⚠️ **Start with `AUTO_BOOK=false`** to verify notifications work first. Change to `true` once confirmed.

---

## Free Alternative

Don't want to pay for Vercel Pro? Use **[cron-job.org](https://cron-job.org)** (free) to trigger your Vercel API:

1. Deploy to Vercel (free Hobby plan — functions work, just disable the built-in cron in `vercel.json`)
2. Go to cron-job.org → Create a new cron job
3. URL: `https://your-app.vercel.app/api/check`
4. Add header: `Authorization: Bearer your_cron_secret`
5. Schedule: `*/30 * * * *`

This gives you every-30-minute checking for free!

---

## Testing Locally

```bash
# Install dependencies
npm install

# Copy env file
cp .env.example .env
# Fill in your real values in .env

# Run a single check manually
node -e "
  process.env.NODE_ENV='development';
  require('./api/check')({headers:{}},{
    status: (s) => ({ json: (d) => console.log('Status:', s, JSON.stringify(d, null, 2)) })
  });
"
```

---

## Monitoring

- **Vercel Dashboard → Your Project → Functions → Logs** — see every run
- You'll receive WhatsApp notifications for:
  - ✅ Successful booking
  - ⚠️ Slot found but auto-booking failed (book manually!)
  - 🔴 Checker errors (check Vercel logs)

---

## Booking Details (Pre-configured)

The bot will fill the form with:

| Field | Value |
|-------|-------|
| Booking Type | Individual booking |
| Reason for visit | Study |
| Passport type | Ordinary |
| Passport-issuing authority | Zambia |
| Minor children | No |
| Schengen countries & dates | Italy 16th May to 25th May |
| Notes | Attending 1 week training facilitated by ICTLO and sponsored by National Pension Scheme Authority |

---

## Target Dates (Priority Order)

| Priority | Dates | Reason |
|----------|-------|--------|
| **Ideal** | May 5, 6, 7, 8, 9, 10, 11, 12 | ≥4 days before May 16 flight |
| **Acceptable** | May 13, 14 | Tight but workable |

The bot books the **earliest available** ideal date first.

---

## Important Notes

- The embassy calendar shows **red = fully booked** and **green = available**
- Cancellations happen at any time — slots can appear green without warning
- The bot runs every 30 minutes, so you could miss a slot for up to 30 minutes
- Once a booking is confirmed, you'll receive a WhatsApp message — check your email too
- The embassy email contact is: **lusaka.visa@esteri.it**
