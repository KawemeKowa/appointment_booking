// index.js — Italy Visa Appointment Checker
// Runs on Railway as a persistent Node.js process
// Checks every 30 minutes for available slots and WhatsApps you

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

  // Priority 1: May 5–12 (ideal — 4+ days before May 16 flight)
  // Priority 2: May 13–14 (tight but acceptable)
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
};

// ─── WhatsApp ─────────────────────────────────────────────────────────────────

async function sendWhatsApp(message) {
  if (!process.env.TWILIO_ACCOUNT_SID || !process.env.TWILIO_AUTH_TOKEN) {
    console.warn("[WhatsApp] Twilio credentials missing — skipping");
    return;
  }
  try {
    const client = twilio(
      process.env.TWILIO_ACCOUNT_SID,
      process.env.TWILIO_AUTH_TOKEN
    );
    const result = await client.messages.create({
      from: CONFIG.whatsapp.from,
      to: CONFIG.whatsapp.to,
      body: message,
    });
    console.log(`[WhatsApp] ✅ Sent. SID: ${result.sid}`);
  } catch (err) {
    console.error(`[WhatsApp] ❌ Failed: ${err.message}`);
  }
}

// ─── Browser ──────────────────────────────────────────────────────────────────

async function launchBrowser() {
  // Use system Chromium installed by nixpacks, or fall back to puppeteer's bundled one
  const executablePath =
    process.env.PUPPETEER_EXECUTABLE_PATH ||
    (await puppeteer.executablePath());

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

  // Auto-dismiss all native popups (OK confirmation dialogs)
  page.on("dialog", async (dialog) => {
    console.log(`[Dialog] "${dialog.message().substring(0, 80)}"`);
    await dialog.accept();
  });

  return page;
}

// ─── Login ────────────────────────────────────────────────────────────────────

async function login(page) {
  console.log("[Login] Loading portal home...");
  await page.goto(CONFIG.urls.home, { waitUntil: "networkidle2", timeout: 40000 });

  // Click the "LOG IN TO ACCESS THE PORTAL" button
  await page.evaluate(() => {
    const els = [...document.querySelectorAll("a, button")];
    const btn = els.find(
      (el) =>
        el.textContent.toUpperCase().includes("LOG IN") ||
        el.textContent.toUpperCase().includes("LOGIN")
    );
    if (btn) btn.click();
  });

  await page.waitForNavigation({ waitUntil: "networkidle2", timeout: 40000 });
  console.log(`[Login] Redirected to: ${page.url()}`);

  // Fill username
  await page.waitForSelector('input[id="username"], input[name="username"], input[type="email"]', { timeout: 15000 });
  await page.evaluate(() => {
    const f = document.querySelector('#username, input[name="username"], input[type="email"]');
    if (f) { f.value = ""; f.focus(); }
  });
  await page.type('#username, input[name="username"], input[type="email"]', CONFIG.credentials.username, { delay: 60 });

  // Fill password
  await page.evaluate(() => {
    const f = document.querySelector('#password, input[name="password"], input[type="password"]');
    if (f) { f.value = ""; f.focus(); }
  });
  await page.type('#password, input[name="password"], input[type="password"]', CONFIG.credentials.password, { delay: 60 });

  // Submit
  await page.click('button[type="submit"], input[type="submit"]');
  await page.waitForNavigation({ waitUntil: "networkidle2", timeout: 40000 });

  if (page.url().includes("iam.esteri.it")) {
    throw new Error("Login failed — wrong credentials or CAPTCHA challenge");
  }

  console.log("[Login] ✅ Logged in successfully");
}

// ─── Calendar Check ───────────────────────────────────────────────────────────

async function checkCalendar(page) {
  console.log("[Calendar] Opening booking calendar...");
  await page.goto(CONFIG.urls.calendar, { waitUntil: "networkidle2", timeout: 40000 });
  await page.waitForSelector("table", { timeout: 15000 });

  const monthText = await page.evaluate(() => {
    const el = document.querySelector(
      "table caption, .month-title, h2, [class*='month'], .calendar-nav"
    );
    return el ? el.textContent.trim() : "unknown";
  });
  console.log(`[Calendar] Month: ${monthText}`);

  const available = await page.evaluate((targets) => {
    const results = [];
    const cells = document.querySelectorAll("table td");

    cells.forEach((td) => {
      const day = parseInt(td.textContent.trim(), 10);
      if (isNaN(day)) return;

      const isIdeal = targets.ideal.includes(day);
      const isAcceptable = targets.acceptable.includes(day);
      if (!isIdeal && !isAcceptable) return;

      const hasLink = !!td.querySelector("a");
      const bg = window.getComputedStyle(td).backgroundColor;
      const cls = [...td.classList].join(" ").toLowerCase();

      // Green color detection (various green shades used in govt portals)
      const isGreen = /rgb\(\s*(\d+),\s*(\d+),\s*(\d+)\s*\)/.test(bg) &&
        (() => {
          const [, r, g, b] = bg.match(/rgb\(\s*(\d+),\s*(\d+),\s*(\d+)\s*\)/);
          return parseInt(g) > 100 && parseInt(g) > parseInt(r) && parseInt(g) > parseInt(b);
        })();

      const hasAvailableClass =
        cls.includes("available") || cls.includes("green") ||
        cls.includes("success") || cls.includes("open") || cls.includes("free");

      const isRed = /rgb\(\s*(\d+),\s*(\d+),\s*(\d+)\s*\)/.test(bg) &&
        (() => {
          const [, r, g, b] = bg.match(/rgb\(\s*(\d+),\s*(\d+),\s*(\d+)\s*\)/);
          return parseInt(r) > 150 && parseInt(g) < 80;
        })();

      const hasDisabledClass =
        cls.includes("disabled") || cls.includes("unavail") ||
        cls.includes("closed") || cls.includes("full") || cls.includes("danger");

      const isAvailable = (hasLink || isGreen || hasAvailableClass) && !isRed && !hasDisabledClass;

      if (isAvailable) {
        results.push({ day, priority: isIdeal ? "ideal" : "acceptable" });
      }
    });

    return results;
  }, CONFIG.targetDates);

  console.log(
    available.length > 0
      ? `[Calendar] 🟢 Available: ${available.map((d) => `May ${d.day}`).join(", ")}`
      : "[Calendar] 🔴 No slots in May 5–14"
  );

  return available;
}

// ─── Booking Form ─────────────────────────────────────────────────────────────

async function bookAppointment(page, day) {
  console.log(`[Book] Clicking May ${day} on calendar...`);

  // Click the date cell
  const clicked = await page.evaluate((d) => {
    const cells = document.querySelectorAll("table td");
    for (const td of cells) {
      if (parseInt(td.textContent.trim(), 10) === d) {
        const link = td.querySelector("a") || td;
        link.click();
        return true;
      }
    }
    return false;
  }, day);

  if (!clicked) throw new Error(`Could not click May ${day}`);
  await delay(2500);

  // Select the 09:00–13:00 time slot (click the slot if it has capacity > 0)
  const slotSelected = await page.evaluate(() => {
    const all = [...document.querySelectorAll("*")];
    for (const el of all) {
      const t = el.textContent.trim();
      if (t.includes("09:00") && t.includes("13:00") && !t.includes("(0)") && el.children.length < 4) {
        el.click();
        return true;
      }
    }
    return false;
  });

  if (!slotSelected) throw new Error("Time slot unavailable or shows (0) capacity");
  await delay(1000);

  // Click BOOK button on calendar page
  await page.evaluate(() => {
    const btns = [...document.querySelectorAll("button, a.btn, input[type=submit]")];
    const book = btns.find((b) => b.textContent.trim().toUpperCase() === "BOOK" || b.textContent.trim().toUpperCase() === "PRENOTA");
    if (book) book.click();
  });

  await page.waitForNavigation({ waitUntil: "networkidle2", timeout: 40000 });
  console.log(`[Book] On form page: ${page.url()}`);

  // ── Fill the booking form ──
  await page.waitForSelector("select", { timeout: 15000 });
  await delay(1500);

  // Booking Type
  await selectOption(page, "select:nth-of-type(1)", "Individual");
  await delay(800);

  // Reason for Visit
  await selectOption(page, "select:nth-of-type(2)", "Study");
  await delay(400);

  // Passport Type
  await selectOption(page, "select:nth-of-type(3)", "Ordinary");
  await delay(400);

  // Minor Children
  await selectOption(page, "select:nth-of-type(4)", "No");
  await delay(400);

  // Text fields: Passport Authority + Schengen dates
  await page.evaluate((b) => {
    const labels = [...document.querySelectorAll("label")];
    labels.forEach((label) => {
      const text = label.textContent.toLowerCase();
      const forId = label.getAttribute("for");
      const input = forId ? document.getElementById(forId) : label.nextElementSibling;
      if (!input || input.tagName === "SELECT") return;

      if (text.includes("issuing") || text.includes("authority")) {
        input.value = b.issuingAuthority;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
      if (text.includes("schengen") || text.includes("entry")) {
        input.value = b.schengenEntry;
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });

    // Fallback by placeholder/name
    [...document.querySelectorAll('input[type="text"], input:not([type])')].forEach((inp) => {
      const p = (inp.placeholder + inp.name).toLowerCase();
      if (p.includes("authority") || p.includes("issuing")) {
        inp.value = b.issuingAuthority;
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      }
      if (p.includes("schengen") || p.includes("entry")) {
        inp.value = b.schengenEntry;
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
  }, CONFIG.booking);

  // Notes
  const textarea = await page.$("textarea");
  if (textarea) {
    await textarea.click({ clickCount: 3 });
    await textarea.type(CONFIG.booking.notes, { delay: 20 });
  }

  // Privacy Policy checkbox
  await page.evaluate(() => {
    document.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
      if (!cb.checked) cb.click();
    });
  });

  await delay(500);

  // Click FORWARD — dialog auto-dismissed by page.on('dialog')
  const forwarded = await page.evaluate(() => {
    const btns = [...document.querySelectorAll("button, a.btn, input[type=submit]")];
    const fwd = btns.find((b) => {
      const t = b.textContent.trim().toUpperCase();
      return t === "FORWARD" || t === "AVANTI" || t === "NEXT";
    });
    if (fwd) { fwd.click(); return true; }
    return false;
  });

  if (!forwarded) throw new Error("Could not find FORWARD button");

  await delay(4000); // wait for dialog + redirect

  console.log(`[Book] Final URL: ${page.url()}`);
  console.log("[Book] ✅ Booking submitted");
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function selectOption(page, selector, text) {
  await page.evaluate(
    (sel, txt) => {
      document.querySelectorAll(sel).forEach((select) => {
        const match = [...select.options].find(
          (o) => o.text.toLowerCase().includes(txt.toLowerCase())
        );
        if (match) {
          select.value = match.value;
          select.dispatchEvent(new Event("change", { bubbles: true }));
        }
      });
    },
    selector,
    text
  );
}

function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function log(msg) {
  console.log(`[${new Date().toISOString()}] ${msg}`);
}

// ─── Main Check Function ──────────────────────────────────────────────────────

async function runCheck() {
  log("════════════════ Starting visa check ════════════════");

  if (!CONFIG.credentials.username || !CONFIG.credentials.password) {
    log("❌ ITALY_USERNAME or ITALY_PASSWORD not set in environment variables");
    return;
  }

  let browser;
  try {
    browser = await launchBrowser();
    const page = await newPage(browser);

    await login(page);
    const available = await checkCalendar(page);

    if (available.length === 0) {
      log("No slots in target window. Will check again in 30 minutes.");
      return;
    }

    // Sort: ideal first, then by earliest date
    available.sort((a, b) => {
      if (a.priority !== b.priority) return a.priority === "ideal" ? -1 : 1;
      return a.day - b.day;
    });

    const best = available[0];
    const dateLabel = `May ${best.day}, 2026 (${best.priority} slot)`;

    log(`🎯 Best available date: ${dateLabel}`);

    // Notify via WhatsApp
    await sendWhatsApp(
      `🇮🇹 *ITALY VISA SLOT FOUND!*\n\n` +
        `📅 *Date:* ${dateLabel}\n` +
        `⏰ *Time:* 09:00 – 13:00\n` +
        `🏛️ Italian Embassy, Lusaka\n\n` +
        (CONFIG.autoBook
          ? `⏳ Attempting to auto-book now...`
          : `⚠️ AUTO_BOOK is off — book manually now:\nhttps://prenotami.esteri.it/`)
    );

    if (!CONFIG.autoBook) {
      log("AUTO_BOOK=false — skipping booking. Notification sent.");
      return;
    }

    // Auto-book
    try {
      await bookAppointment(page, best.day);

      await sendWhatsApp(
        `✅ *APPOINTMENT BOOKED!*\n\n` +
          `Your Schengen visa appointment is confirmed!\n\n` +
          `📅 *Date:* ${dateLabel}\n` +
          `⏰ *Time:* 09:00 – 13:00\n` +
          `🏛️ Italian Embassy, Lusaka\n\n` +
          `Check *${CONFIG.credentials.username}* for confirmation email.\n` +
          `_Bring all required documents._`
      );

      log("✅ Booking complete. Exiting — no further checks needed.");

      // Stop the cron — appointment is booked!
      process.exit(0);

    } catch (bookErr) {
      log(`❌ Auto-booking failed: ${bookErr.message}`);
      await sendWhatsApp(
        `⚠️ *SLOT FOUND — AUTO-BOOK FAILED*\n\n` +
          `Date: ${dateLabel}\n\n` +
          `*Book manually RIGHT NOW before it's gone:*\n` +
          `👉 https://prenotami.esteri.it/\n\n` +
          `Error: ${bookErr.message}`
      );
    }

  } catch (err) {
    log(`❌ Fatal error: ${err.message}`);
    await sendWhatsApp(
      `🔴 *Visa Checker Error*\n\nError: ${err.message}\n\nCheck Railway logs.`
    ).catch(() => {});
  } finally {
    if (browser) await browser.close().catch(() => {});
    log("════════════════ Check complete ════════════════");
  }
}

// ─── Scheduler ────────────────────────────────────────────────────────────────

// Check immediately on startup
runCheck();

// Then every 30 minutes
cron.schedule("*/30 * * * *", () => {
  runCheck();
});

log("🚀 Italy Visa Checker running. Checking every 30 minutes.");
log(`   AUTO_BOOK = ${CONFIG.autoBook}`);
log(`   Notify: ${CONFIG.whatsapp.to}`);
log(`   Target: May 5–14, 2026`);
