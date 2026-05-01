// index.js — Italy Visa Appointment Checker
// Runs on Railway as a persistent Node.js process
// Checks every 30 minutes for available slots and WhatsApps you
//
// HTTP Endpoints:
//   GET /             → status dashboard (last result, next check time)
//   GET /check        → trigger a full live check right now
//   GET /check?dry=1  → dry run: login + scan calendar, NO WhatsApp, NO booking
//   GET /health       → simple 200 OK health check

const http = require("http");
const cron = require("node-cron");
const puppeteer = require("puppeteer");
const twilio = require("twilio");

// ─── Config ───────────────────────────────────────────────────────────────────

const CONFIG = {
  credentials: {
    username: process.env.ITALY_USERNAME,
    password: process.env.ITALY_PASSWORD,
  },
  urls: {
    home: "https://prenotami.esteri.it/",
    calendar:
      "https://prenotami.esteri.it/BookingCalendar?selectedService=VISAS%3A%20TOURISM%2FFRIEND%20AND%20FAMILY%20VISIT%2FBUSINESS%2F%20INVITATION%2FMISSION%2FSTUDY",
  },
  targetDates: {
    ideal: [5, 6, 7, 8, 9, 10, 11, 12],
    acceptable: [13, 14],
  },
  booking: {
    type: "Individual booking",
    reason: "Study",
    passportType: "Ordinary",
    issuingAuthority: "Zambia",
    minorChildren: "No",
    schengenEntry: "Italy 16th May to 25th May",
    notes:
      "Attending 1 week training facilitated by ICTLO and sponsored by National Pension Scheme Authority",
  },
  whatsapp: {
    to: `whatsapp:${process.env.WHATSAPP_TO || "+260978087633"}`,
    from: `whatsapp:${process.env.TWILIO_WHATSAPP_FROM}`,
  },
  autoBook: process.env.AUTO_BOOK === "true",
  port: parseInt(process.env.PORT || "3000", 10),
};

// ─── Runtime State ────────────────────────────────────────────────────────────

const STATE = {
  running: false,
  lastCheck: null,
  lastResult: null,
  totalChecks: 0,
  startedAt: new Date().toISOString(),
};

// ─── Logging ──────────────────────────────────────────────────────────────────

function log(msg) {
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

// ─── WhatsApp ─────────────────────────────────────────────────────────────────

async function sendWhatsApp(message, dryRun = false) {
  if (dryRun) {
    log(`[WhatsApp] DRY RUN — message would be:\n${message}`);
    return;
  }
  if (!process.env.TWILIO_ACCOUNT_SID || !process.env.TWILIO_AUTH_TOKEN) {
    log("[WhatsApp] ⚠️  Twilio credentials missing — skipping");
    return;
  }
  try {
    const client = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
    const result = await client.messages.create({
      from: CONFIG.whatsapp.from,
      to: CONFIG.whatsapp.to,
      body: message,
    });
    log(`[WhatsApp] ✅ Sent. SID: ${result.sid}`);
  } catch (err) {
    log(`[WhatsApp] ❌ Failed: ${err.message}`);
  }
}

// ─── Browser ──────────────────────────────────────────────────────────────────

async function launchBrowser() {
  const executablePath =
    process.env.PUPPETEER_EXECUTABLE_PATH || (await puppeteer.executablePath());
  return puppeteer.launch({
    executablePath,
    headless: true,
    args: [
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--window-size=1280,800",
      "--disable-blink-features=AutomationControlled",
    ],
  });
}

async function newPage(browser) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  await page.setUserAgent(
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
      "(KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
  );
  await page.setExtraHTTPHeaders({ "Accept-Language": "en-US,en;q=0.9" });
  page.on("dialog", async (dialog) => {
    log(`[Dialog] "${dialog.message().substring(0, 80)}"`);
    await dialog.accept();
  });
  return page;
}

// ─── Login ────────────────────────────────────────────────────────────────────

async function login(page) {
  log("[Login] Loading portal...");
  await page.goto(CONFIG.urls.home, { waitUntil: "networkidle2", timeout: 40000 });

  await page.evaluate(() => {
    const btn = [...document.querySelectorAll("a, button")].find(
      (el) => el.textContent.toUpperCase().includes("LOG IN") || el.textContent.toUpperCase().includes("LOGIN")
    );
    if (btn) btn.click();
  });

  await page.waitForNavigation({ waitUntil: "networkidle2", timeout: 40000 });
  log(`[Login] On: ${page.url()}`);

  await page.waitForSelector('#username, input[name="username"], input[type="email"]', { timeout: 15000 });
  await page.evaluate(() => {
    const f = document.querySelector('#username, input[name="username"], input[type="email"]');
    if (f) { f.value = ""; f.focus(); }
  });
  await page.type('#username, input[name="username"], input[type="email"]', CONFIG.credentials.username, { delay: 60 });

  await page.evaluate(() => {
    const f = document.querySelector('#password, input[name="password"], input[type="password"]');
    if (f) { f.value = ""; f.focus(); }
  });
  await page.type('#password, input[name="password"], input[type="password"]', CONFIG.credentials.password, { delay: 60 });

  await page.click('button[type="submit"], input[type="submit"]');
  await page.waitForNavigation({ waitUntil: "networkidle2", timeout: 40000 });

  if (page.url().includes("iam.esteri.it")) {
    throw new Error("Login failed — wrong credentials or CAPTCHA challenge");
  }
  log("[Login] ✅ Success");
}

// ─── Calendar Check ───────────────────────────────────────────────────────────

async function checkCalendar(page) {
  log("[Calendar] Loading calendar...");
  await page.goto(CONFIG.urls.calendar, { waitUntil: "networkidle2", timeout: 40000 });
  await page.waitForSelector("table", { timeout: 15000 });

  const monthText = await page.evaluate(() => {
    const el = document.querySelector("table caption, .month-title, h2, [class*='month']");
    return el ? el.textContent.trim() : "unknown";
  });
  log(`[Calendar] Month: ${monthText}`);

  // Dump all calendar cells so we can debug what colours are being seen
  const allCells = await page.evaluate(() =>
    [...document.querySelectorAll("table td")].map((td) => ({
      text: td.textContent.trim(),
      bg: window.getComputedStyle(td).backgroundColor,
      cls: [...td.classList].join(" "),
      hasLink: !!td.querySelector("a"),
    }))
  );

  const dayCells = allCells.filter((c) => !isNaN(parseInt(c.text, 10)));
  log(`[Calendar] Day cells detected: ${JSON.stringify(dayCells)}`);

  const available = dayCells.filter(({ text, bg, cls, hasLink }) => {
    const day = parseInt(text, 10);
    if (!CONFIG.targetDates.ideal.includes(day) && !CONFIG.targetDates.acceptable.includes(day)) return false;

    const rgbMatch = bg.match(/rgb\(\s*(\d+),\s*(\d+),\s*(\d+)\s*\)/);
    const isGreen = rgbMatch
      ? parseInt(rgbMatch[2]) > 100 && parseInt(rgbMatch[2]) > parseInt(rgbMatch[1]) && parseInt(rgbMatch[2]) > parseInt(rgbMatch[3])
      : false;
    const isRed = rgbMatch
      ? parseInt(rgbMatch[1]) > 150 && parseInt(rgbMatch[2]) < 80
      : false;
    const hasAvailableClass = /available|green|success|open|free/.test(cls);
    const hasDisabledClass = /disabled|unavail|closed|full|danger/.test(cls);

    return (hasLink || isGreen || hasAvailableClass) && !isRed && !hasDisabledClass;
  }).map(({ text, bg, cls }) => ({
    day: parseInt(text, 10),
    priority: CONFIG.targetDates.ideal.includes(parseInt(text, 10)) ? "ideal" : "acceptable",
    bg,
    cls,
  }));

  log(
    available.length
      ? `[Calendar] 🟢 Available: ${available.map((d) => `May ${d.day}`).join(", ")}`
      : "[Calendar] 🔴 No slots in May 5–14"
  );

  return { available, monthText, allCells: dayCells };
}

// ─── Booking Form ─────────────────────────────────────────────────────────────

async function bookAppointment(page, day) {
  log(`[Book] Selecting May ${day}...`);

  const clicked = await page.evaluate((d) => {
    for (const td of document.querySelectorAll("table td")) {
      if (parseInt(td.textContent.trim(), 10) === d) {
        (td.querySelector("a") || td).click();
        return true;
      }
    }
    return false;
  }, day);

  if (!clicked) throw new Error(`Could not click May ${day}`);
  await delay(2500);

  const slotSelected = await page.evaluate(() => {
    for (const el of [...document.querySelectorAll("*")]) {
      const t = el.textContent.trim();
      if (t.includes("09:00") && t.includes("13:00") && !t.includes("(0)") && el.children.length < 4) {
        el.click();
        return true;
      }
    }
    return false;
  });

  if (!slotSelected) throw new Error("Time slot shows (0) or not found");
  await delay(1000);

  await page.evaluate(() => {
    const book = [...document.querySelectorAll("button, a.btn, input[type=submit]")]
      .find((b) => ["BOOK", "PRENOTA"].includes(b.textContent.trim().toUpperCase()));
    if (book) book.click();
  });

  await page.waitForNavigation({ waitUntil: "networkidle2", timeout: 40000 });
  await page.waitForSelector("select", { timeout: 15000 });
  await delay(1500);

  await selectOption(page, "select:nth-of-type(1)", "Individual"); await delay(800);
  await selectOption(page, "select:nth-of-type(2)", "Study");      await delay(400);
  await selectOption(page, "select:nth-of-type(3)", "Ordinary");   await delay(400);
  await selectOption(page, "select:nth-of-type(4)", "No");         await delay(400);

  await page.evaluate((b) => {
    [...document.querySelectorAll("label")].forEach((label) => {
      const t = label.textContent.toLowerCase();
      const input = document.getElementById(label.getAttribute("for")) || label.nextElementSibling;
      if (!input || input.tagName === "SELECT") return;
      if (t.includes("issuing") || t.includes("authority")) {
        input.value = b.issuingAuthority;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      if (t.includes("schengen") || t.includes("entry")) {
        input.value = b.schengenEntry;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
  }, CONFIG.booking);

  const textarea = await page.$("textarea");
  if (textarea) { await textarea.click({ clickCount: 3 }); await textarea.type(CONFIG.booking.notes, { delay: 20 }); }

  await page.evaluate(() => {
    document.querySelectorAll('input[type="checkbox"]').forEach((cb) => { if (!cb.checked) cb.click(); });
  });
  await delay(500);

  const forwarded = await page.evaluate(() => {
    const fwd = [...document.querySelectorAll("button, a.btn, input[type=submit]")]
      .find((b) => ["FORWARD", "AVANTI", "NEXT"].includes(b.textContent.trim().toUpperCase()));
    if (fwd) { fwd.click(); return true; }
    return false;
  });

  if (!forwarded) throw new Error("FORWARD button not found");
  await delay(4000);
  log(`[Book] ✅ Done. Final URL: ${page.url()}`);
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function selectOption(page, selector, text) {
  await page.evaluate((sel, txt) => {
    document.querySelectorAll(sel).forEach((select) => {
      const match = [...select.options].find((o) => o.text.toLowerCase().includes(txt.toLowerCase()));
      if (match) { select.value = match.value; select.dispatchEvent(new Event("change", { bubbles: true })); }
    });
  }, selector, text);
}

function delay(ms) { return new Promise((r) => setTimeout(r, ms)); }

// ─── Core Check ───────────────────────────────────────────────────────────────

async function runCheck(dryRun = false) {
  if (STATE.running) {
    log("[Check] Already in progress — skipping");
    return { skipped: true, reason: "Already running" };
  }

  STATE.running = true;
  STATE.totalChecks++;
  const t0 = Date.now();
  log(`════ ${dryRun ? "DRY RUN" : "LIVE CHECK"} #${STATE.totalChecks} ════`);

  if (!CONFIG.credentials.username || !CONFIG.credentials.password) {
    STATE.running = false;
    return { success: false, error: "Missing ITALY_USERNAME or ITALY_PASSWORD env vars" };
  }

  let browser, result;
  try {
    browser = await launchBrowser();
    const page = await newPage(browser);
    await login(page);
    const { available, monthText, allCells } = await checkCalendar(page);

    if (!available.length) {
      result = { success: true, slotsFound: false, monthText, allCells, dryRun };
    } else {
      available.sort((a, b) => (a.priority !== b.priority ? (a.priority === "ideal" ? -1 : 1) : a.day - b.day));
      const best = available[0];
      const dateLabel = `May ${best.day}, 2026 (${best.priority})`;
      log(`🎯 Best: ${dateLabel}`);

      await sendWhatsApp(
        `🇮🇹 *ITALY VISA SLOT FOUND!*\n\n📅 *Date:* ${dateLabel}\n⏰ 09:00–13:00\n🏛️ Italian Embassy, Lusaka\n\n` +
          (CONFIG.autoBook && !dryRun ? `⏳ Auto-booking now...` : `⚠️ Book manually:\nhttps://prenotami.esteri.it/`),
        dryRun
      );

      if (CONFIG.autoBook && !dryRun) {
        try {
          await bookAppointment(page, best.day);
          await sendWhatsApp(
            `✅ *BOOKED!*\n\n📅 ${dateLabel}\n⏰ 09:00–13:00\n🏛️ Italian Embassy, Lusaka\n\nCheck ${CONFIG.credentials.username} for confirmation email.`
          );
          result = { success: true, slotsFound: true, booked: true, date: dateLabel, dryRun };
          setTimeout(() => process.exit(0), 2000);
        } catch (bookErr) {
          log(`❌ Booking failed: ${bookErr.message}`);
          await sendWhatsApp(`⚠️ SLOT FOUND — BOOKING FAILED\n\nDate: ${dateLabel}\nBook manually NOW:\nhttps://prenotami.esteri.it/\n\nError: ${bookErr.message}`);
          result = { success: true, slotsFound: true, booked: false, bookingError: bookErr.message, date: dateLabel, dryRun };
        }
      } else {
        result = { success: true, slotsFound: true, booked: false, note: dryRun ? "Dry run — no booking attempted" : "AUTO_BOOK=false", date: dateLabel, available, dryRun };
      }
    }
  } catch (err) {
    log(`❌ ${err.message}`);
    await sendWhatsApp(`🔴 Visa Checker Error\n\n${err.message}`, dryRun);
    result = { success: false, error: err.message, dryRun };
  } finally {
    if (browser) await browser.close().catch(() => {});
    STATE.running = false;
    STATE.lastCheck = new Date().toISOString();
    STATE.lastResult = result;
    log(`════ Done in ${((Date.now() - t0) / 1000).toFixed(1)}s ════`);
  }
  return result;
}

// ─── HTTP Server ──────────────────────────────────────────────────────────────

function nextCronTime() {
  const now = new Date();
  const next = new Date(now);
  const m = now.getMinutes();
  next.setMinutes(m < 30 ? 30 : 60, 0, 0);
  if (m >= 30) next.setHours(next.getHours() + 1);
  return next.toISOString();
}

const server = http.createServer(async (req, res) => {
  const rawUrl = req.url || "/";
  const path = rawUrl.split("?")[0];
  const query = Object.fromEntries(new URLSearchParams(rawUrl.includes("?") ? rawUrl.split("?")[1] : ""));

  if (path === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    return res.end(JSON.stringify({ status: "ok", uptime: process.uptime() }));
  }

  if (path === "/") {
    const last = STATE.lastResult ? `<pre>${JSON.stringify(STATE.lastResult, null, 2)}</pre>` : "<p>No check run yet.</p>";
    res.writeHead(200, { "Content-Type": "text/html" });
    return res.end(`<!DOCTYPE html><html><head><meta charset="UTF-8">
<title>🇮🇹 Visa Checker</title>
<style>
  body{font-family:monospace;max-width:680px;margin:40px auto;padding:0 20px;background:#0f0f0f;color:#e0e0e0}
  h1{color:#4fc3f7} .card{background:#1a1a1a;border:1px solid #333;border-radius:8px;padding:16px;margin:16px 0}
  .lbl{color:#888;font-size:.8em;margin-top:8px} .val{color:#fff}
  .green{color:#66bb6a}.yellow{color:#ffa726}.red{color:#ef5350}
  a.btn{display:inline-block;margin:6px 6px 6px 0;padding:10px 18px;border-radius:6px;text-decoration:none;font-weight:bold}
  .b1{background:#1565c0;color:#fff}.b2{background:#2e2e2e;color:#ccc}
  pre{background:#111;padding:12px;border-radius:6px;overflow-x:auto;font-size:.78em;color:#aaa;white-space:pre-wrap}
</style></head><body>
<h1>🇮🇹 Italy Visa Checker</h1>
<div class="card">
  <div class="lbl">Status</div><div class="val ${STATE.running ? "yellow" : "green"}">${STATE.running ? "⏳ Running..." : "✅ Idle"}</div>
  <div class="lbl">Checks run</div><div class="val">${STATE.totalChecks}</div>
  <div class="lbl">Last check</div><div class="val">${STATE.lastCheck || "—"}</div>
  <div class="lbl">Next scheduled</div><div class="val">${nextCronTime()}</div>
  <div class="lbl">AUTO_BOOK</div><div class="val ${CONFIG.autoBook ? "green" : "yellow"}">${CONFIG.autoBook ? "✅ ON" : "⚠️ OFF"}</div>
</div>
<div class="card"><div class="lbl">Last result</div>${last}</div>
<div class="card">
  <div class="lbl">Manual triggers</div>
  <a class="btn b1" href="/check">▶ Run Full Check</a>
  <a class="btn b2" href="/check?dry=1">🧪 Dry Run (no WhatsApp / no booking)</a>
</div>
${STATE.running ? "<script>setTimeout(()=>location.reload(),5000)</script>" : ""}
</body></html>`);
  }

  if (path === "/check") {
    const dryRun = query.dry === "1";
    log(`[HTTP] Manual trigger — dryRun=${dryRun}`);

    res.writeHead(200, { "Content-Type": "text/html" });
    res.write(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Running...</title>
<style>body{font-family:monospace;max-width:680px;margin:40px auto;padding:0 20px;background:#0f0f0f;color:#e0e0e0}
h1{color:#4fc3f7}pre{background:#111;padding:14px;border-radius:6px;overflow-x:auto;white-space:pre-wrap;font-size:.8em;color:#aaa}
.green{color:#66bb6a}.red{color:#ef5350}.yellow{color:#ffa726}a{color:#4fc3f7}</style></head><body>
<h1>${dryRun ? "🧪 Dry Run" : "▶ Live Check"}</h1>
<p>${dryRun ? "Login + calendar scan only. No WhatsApp. No booking." : "Full check with WhatsApp notification and auto-booking."}</p>
<p>⏳ Running — takes ~60 seconds. Watch Railway logs for real-time output.</p>`);

    try {
      const result = await runCheck(dryRun);
      const col = result.success ? (result.slotsFound ? "green" : "yellow") : "red";
      res.write(`<h2 class="${col}">Result</h2><pre>${JSON.stringify(result, null, 2)}</pre>`);
    } catch (err) {
      res.write(`<h2 class="red">Error</h2><pre>${err.message}</pre>`);
    }

    res.write(`<p><a href="/">← Dashboard</a></p></body></html>`);
    return res.end();
  }

  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("Not found. Try /, /check, or /check?dry=1");
});

server.listen(CONFIG.port, () => log(`🌐 Server on port ${CONFIG.port}`));

// ─── Scheduler ────────────────────────────────────────────────────────────────

runCheck(false); // immediate check on startup

cron.schedule("*/30 * * * *", () => {
  log("[Cron] Scheduled trigger");
  runCheck(false);
});

log("🚀 Started. Endpoints: /  /check  /check?dry=1  /health");
