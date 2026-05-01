// api/check.js
// Italian Embassy Visa Appointment Checker & Auto-Booker
// Deploys as a Vercel serverless function triggered every 30 minutes via cron

const chromium = require("@sparticuz/chromium");
const puppeteer = require("puppeteer-core");
const twilio = require("twilio");

// ─── Configuration ────────────────────────────────────────────────────────────

const CONFIG = {
  urls: {
    home: "https://prenotami.esteri.it/",
    userArea: "https://prenotami.esteri.it/UserArea",
    // Direct URL to the visa booking calendar — skips several navigation steps
    calendar:
      "https://prenotami.esteri.it/BookingCalendar?selectedService=VISAS%3A%20TOURISM%2FFRIEND%20AND%20FAMILY%20VISIT%2FBUSINESS%2F%20INVITATION%2FMISSION%2FSTUDY",
  },

  credentials: {
    username: process.env.ITALY_USERNAME,
    password: process.env.ITALY_PASSWORD,
  },

  // Target date window in May 2026
  // Priority 1: May 5–12 (ideal — gives 5 day buffer before the 16th flight)
  // Priority 2: May 13–14 (acceptable fallback)
  targetDates: {
    ideal: [5, 6, 7, 8, 9, 10, 11, 12],
    acceptable: [13, 14],
    month: "maggio 2026", // Italian month name shown on calendar
  },

  // Form values to fill in the booking form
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

  timeouts: {
    navigation: 40000,
    element: 15000,
    short: 3000,
  },
};

// ─── Browser Setup ────────────────────────────────────────────────────────────

async function launchBrowser() {
  return puppeteer.launch({
    args: [
      ...chromium.args,
      "--no-sandbox",
      "--disable-setuid-sandbox",
      "--disable-dev-shm-usage",
      "--disable-blink-features=AutomationControlled",
    ],
    defaultViewport: { width: 1280, height: 800 },
    executablePath: await chromium.executablePath(),
    headless: chromium.headless,
    ignoreHTTPSErrors: true,
  });
}

async function newPage(browser) {
  const page = await browser.newPage();

  // Appear as a real browser, not a bot
  await page.setUserAgent(
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
      "(KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"
  );
  await page.setExtraHTTPHeaders({ "Accept-Language": "en-US,en;q=0.9" });

  // Auto-accept all native browser dialogs (OK on popups)
  page.on("dialog", async (dialog) => {
    const msg = dialog.message();
    console.log(`[Dialog] ${msg}`);
    await dialog.accept();
  });

  return page;
}

// ─── WhatsApp Notifications ───────────────────────────────────────────────────

async function sendWhatsApp(message) {
  if (!process.env.TWILIO_ACCOUNT_SID || !process.env.TWILIO_AUTH_TOKEN) {
    console.warn("[WhatsApp] Twilio credentials not configured — skipping SMS");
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
    console.log(`[WhatsApp] Sent successfully. SID: ${result.sid}`);
  } catch (err) {
    console.error(`[WhatsApp] Failed to send: ${err.message}`);
  }
}

// ─── Login ────────────────────────────────────────────────────────────────────

async function login(page) {
  console.log("[Login] Navigating to portal home...");
  await page.goto(CONFIG.urls.home, {
    waitUntil: "networkidle2",
    timeout: CONFIG.timeouts.navigation,
  });

  // Click "LOG IN TO ACCESS THE PORTAL" button
  await page.waitForSelector("a.btn, button.btn, .btn-primary", {
    timeout: CONFIG.timeouts.element,
  });

  const clicked = await page.evaluate(() => {
    const allLinks = [...document.querySelectorAll("a, button")];
    const loginBtn = allLinks.find(
      (el) =>
        el.textContent.toUpperCase().includes("LOG IN") ||
        el.textContent.toUpperCase().includes("LOGIN") ||
        el.href?.includes("login")
    );
    if (loginBtn) {
      loginBtn.click();
      return true;
    }
    return false;
  });

  if (!clicked) {
    // Fallback: look for any login-related link
    await page.click('[href*="login"], [href*="Login"], .btn-primary');
  }

  // Wait for redirect to IAM login page
  await page.waitForNavigation({
    waitUntil: "networkidle2",
    timeout: CONFIG.timeouts.navigation,
  });

  console.log(`[Login] On page: ${page.url()}`);

  // Fill username field
  await page.waitForSelector('input[id="username"], input[name="username"], input[type="email"]', {
    timeout: CONFIG.timeouts.element,
  });

  await page.evaluate((username) => {
    const field =
      document.querySelector("#username") ||
      document.querySelector('input[name="username"]') ||
      document.querySelector('input[type="email"]');
    if (field) {
      field.value = "";
      field.focus();
    }
  }, CONFIG.credentials.username);

  await page.type(
    '#username, input[name="username"], input[type="email"]',
    CONFIG.credentials.username,
    { delay: 50 }
  );

  // Fill password field
  await page.evaluate(() => {
    const field =
      document.querySelector("#password") ||
      document.querySelector('input[name="password"]') ||
      document.querySelector('input[type="password"]');
    if (field) {
      field.value = "";
      field.focus();
    }
  });

  await page.type(
    '#password, input[name="password"], input[type="password"]',
    CONFIG.credentials.password,
    { delay: 50 }
  );

  // Click Next / Submit
  await page.click('button[type="submit"], input[type="submit"], button.btn');

  await page.waitForNavigation({
    waitUntil: "networkidle2",
    timeout: CONFIG.timeouts.navigation,
  });

  const currentUrl = page.url();
  console.log(`[Login] Post-login URL: ${currentUrl}`);

  if (currentUrl.includes("iam.esteri.it")) {
    throw new Error(
      "Login failed — still on IAM page. Check credentials or CAPTCHA."
    );
  }

  console.log("[Login] ✅ Login successful");
}

// ─── Calendar Checking ────────────────────────────────────────────────────────

async function checkCalendarForAvailability(page) {
  console.log("[Calendar] Navigating to booking calendar...");

  await page.goto(CONFIG.urls.calendar, {
    waitUntil: "networkidle2",
    timeout: CONFIG.timeouts.navigation,
  });

  // Make sure we're on the right page
  await page.waitForSelector("table", { timeout: CONFIG.timeouts.element });

  // Verify it's maggio 2026
  const monthYear = await page.evaluate(() => {
    const header = document.querySelector(
      "table caption, .calendar-title, h2, .month-title, [class*='month']"
    );
    return header ? header.textContent.trim().toLowerCase() : "";
  });
  console.log(`[Calendar] Month shown: "${monthYear}"`);

  // Find available dates in the target range
  const foundDates = await page.evaluate((targetDates) => {
    const results = [];

    // Get all <td> elements in the calendar table
    const cells = document.querySelectorAll("table td, .calendar td, td.day");

    cells.forEach((td) => {
      const text = td.textContent.trim();
      const dayNum = parseInt(text, 10);

      // Must be a valid day number in our target range
      if (isNaN(dayNum)) return;
      const isIdeal = targetDates.ideal.includes(dayNum);
      const isAcceptable = targetDates.acceptable.includes(dayNum);
      if (!isIdeal && !isAcceptable) return;

      // --- Availability detection (multiple strategies) ---

      // Strategy 1: Has a clickable <a> tag inside (available slots always have links)
      const hasLink = !!td.querySelector("a");

      // Strategy 2: Check computed background color for green shades
      const bg = window.getComputedStyle(td).backgroundColor;
      // Covers Bootstrap success green (40,167,69), material green (76,175,80),
      // and similar greens used in Italian govt portals
      const isGreen =
        /rgb\(\s*(2[0-9]|3[0-9]|4[0-9]|5[0-9]|6[0-9]|7[0-9]),\s*(1[2-9][0-9]|[2-9][0-9]),\s*(2[0-9]|3[0-9]|4[0-9]|5[0-9]|6[0-9])\s*\)/.test(
          bg
        );

      // Strategy 3: Class name contains hints
      const cls = [...td.classList].join(" ").toLowerCase();
      const hasAvailableClass =
        cls.includes("available") ||
        cls.includes("open") ||
        cls.includes("green") ||
        cls.includes("success") ||
        cls.includes("free");

      // Strategy 4: Not disabled / not red
      const isRed =
        /rgb\(\s*(1[5-9][0-9]|2[0-5][0-9]),\s*([0-9]|[1-9][0-9]),\s*([0-9]|[1-9][0-9])\s*\)/.test(
          bg
        );
      const hasDisabledClass =
        cls.includes("disable") ||
        cls.includes("unavail") ||
        cls.includes("closed") ||
        cls.includes("full") ||
        cls.includes("danger");

      const isAvailable =
        (hasLink || isGreen || hasAvailableClass) &&
        !isRed &&
        !hasDisabledClass;

      if (isAvailable) {
        results.push({
          day: dayNum,
          priority: isIdeal ? "ideal" : "acceptable",
          bg,
          cls,
          hasLink,
          isGreen,
          hasAvailableClass,
        });
      }
    });

    return results;
  }, CONFIG.targetDates);

  console.log(
    `[Calendar] Dates checked. Found ${foundDates.length} available slot(s):`,
    foundDates.map((d) => `May ${d.day} (${d.priority})`)
  );

  return foundDates;
}

// ─── Booking Flow ─────────────────────────────────────────────────────────────

async function bookDate(page, dayNum) {
  console.log(`[Booking] Attempting to book May ${dayNum}...`);

  // Step 1: Click the date on the calendar
  const dateClicked = await page.evaluate((day) => {
    const cells = document.querySelectorAll("table td");
    for (const td of cells) {
      if (parseInt(td.textContent.trim(), 10) === day) {
        const link = td.querySelector("a") || td;
        link.click();
        return true;
      }
    }
    return false;
  }, dayNum);

  if (!dateClicked) {
    throw new Error(`Could not click date: May ${dayNum}`);
  }

  console.log(`[Booking] Clicked May ${dayNum}, waiting for time slot...`);
  await delay(2500);

  // Step 2: Wait for the time slot to appear and have available slots (>0)
  const slotAvailable = await page.evaluate(() => {
    // Look for the time slot button/div with available count
    const allElements = document.querySelectorAll("*");
    for (const el of allElements) {
      const text = el.textContent;
      if (
        text.includes("09:00") &&
        text.includes("13:00") &&
        !text.includes("(0)")
      ) {
        // Check if it's a direct element (not a parent with other content)
        if (el.children.length < 3) {
          el.click();
          return true;
        }
      }
    }
    // Fallback: click any element that looks like a time slot
    const slotEl =
      document.querySelector(".slot-btn, .time-slot, .btn-slot, .slot") ||
      document.querySelector('[class*="slot"]:not([class*="no"])');
    if (slotEl && !slotEl.textContent.includes("(0)")) {
      slotEl.click();
      return true;
    }
    return false;
  });

  if (!slotAvailable) {
    throw new Error(
      `Time slot for May ${dayNum} shows 0 available or could not be clicked`
    );
  }

  console.log("[Booking] Time slot selected. Clicking BOOK button...");
  await delay(1000);

  // Step 3: Click the BOOK button on the calendar page
  await page.evaluate(() => {
    const allBtns = document.querySelectorAll("button, a.btn, input[type=submit]");
    for (const btn of allBtns) {
      const txt = btn.textContent.trim().toUpperCase();
      if (txt === "BOOK" || txt === "PRENOTA") {
        btn.click();
        return;
      }
    }
  });

  await page.waitForNavigation({
    waitUntil: "networkidle2",
    timeout: CONFIG.timeouts.navigation,
  });

  console.log(`[Booking] On booking form: ${page.url()}`);

  // Step 4: Fill in the booking form
  await fillBookingForm(page);

  return true;
}

async function fillBookingForm(page) {
  console.log("[Form] Filling booking information...");

  await page.waitForSelector("select, input, textarea", {
    timeout: CONFIG.timeouts.element,
  });
  await delay(1500);

  // ── Booking Type (first select) ──
  await selectByText(page, "select:nth-of-type(1)", "Individual");
  await delay(800); // wait for dynamic fields to appear

  // ── Reason for Visit ──
  await selectByText(page, 'select[name*="reason" i], select:nth-of-type(2)', "Study");
  await delay(400);

  // ── Passport Type ──
  await selectByText(page, 'select[name*="passport" i], select:nth-of-type(3)', "Ordinary");
  await delay(400);

  // ── Minor Children ──
  await selectByText(page, 'select[name*="minor" i], select:nth-of-type(4)', "No");
  await delay(400);

  // ── Fill text inputs (Passport Authority + Schengen) ──
  // Use label proximity to identify each field
  await page.evaluate((booking) => {
    const labels = document.querySelectorAll("label");
    labels.forEach((label) => {
      const text = label.textContent.toLowerCase();
      const forId = label.getAttribute("for");
      const input = forId
        ? document.getElementById(forId)
        : label.nextElementSibling;

      if (!input || input.tagName === "SELECT") return;

      if (
        text.includes("issuing") ||
        text.includes("authority") ||
        text.includes("passport-iss")
      ) {
        input.value = booking.issuingAuthority;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }

      if (text.includes("schengen") || text.includes("date of entry")) {
        input.value = booking.schengenEntry;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });

    // Fallback: fill inputs by placeholder or surrounding text
    const inputs = document.querySelectorAll('input[type="text"], input:not([type])');
    inputs.forEach((inp) => {
      const placeholder = (inp.placeholder || "").toLowerCase();
      const name = (inp.name || "").toLowerCase();
      if (
        placeholder.includes("authority") ||
        placeholder.includes("issuing") ||
        name.includes("authority") ||
        name.includes("issuing")
      ) {
        inp.value = booking.issuingAuthority;
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      }
      if (
        placeholder.includes("schengen") ||
        placeholder.includes("entry") ||
        name.includes("schengen")
      ) {
        inp.value = booking.schengenEntry;
        inp.dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
  }, CONFIG.booking);

  // ── Notes textarea ──
  const textareaExists = await page.$("textarea");
  if (textareaExists) {
    await textareaExists.click({ clickCount: 3 });
    await textareaExists.type(CONFIG.booking.notes, { delay: 20 });
  }

  await delay(500);

  // ── Privacy Policy checkbox ──
  await page.evaluate(() => {
    const checkboxes = document.querySelectorAll('input[type="checkbox"]');
    checkboxes.forEach((cb) => {
      if (!cb.checked) cb.click();
    });
  });

  await delay(500);

  // ── Click FORWARD ──
  console.log("[Form] Clicking FORWARD button...");
  const forwarded = await page.evaluate(() => {
    const allBtns = document.querySelectorAll("button, a.btn, input[type=submit]");
    for (const btn of allBtns) {
      const txt = btn.textContent.trim().toUpperCase();
      if (txt === "FORWARD" || txt === "AVANTI" || txt === "NEXT") {
        btn.click();
        return true;
      }
    }
    return false;
  });

  if (!forwarded) {
    throw new Error("Could not find FORWARD button on booking form");
  }

  // Dialog will be auto-accepted by the page.on('dialog') listener set up in newPage()
  await delay(3000);

  // Final check — if we're still on the form URL, something went wrong
  const finalUrl = page.url();
  console.log(`[Form] Final URL after submission: ${finalUrl}`);

  if (finalUrl.includes("/Booking/")) {
    // Still on booking page — check for error messages
    const errorMsg = await page.evaluate(() => {
      const alerts = document.querySelectorAll(
        ".alert-danger, .error, [class*='error']"
      );
      return alerts.length > 0 ? alerts[0].textContent.trim() : null;
    });
    if (errorMsg) {
      throw new Error(`Booking form error: ${errorMsg}`);
    }
  }

  console.log("[Form] ✅ Form submitted successfully");
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function selectByText(page, selector, textFragment) {
  await page.evaluate(
    (sel, text) => {
      const selects = document.querySelectorAll(sel);
      for (const select of selects) {
        const options = [...select.options];
        const match = options.find(
          (o) =>
            o.text.toLowerCase().includes(text.toLowerCase()) ||
            o.value.toLowerCase().includes(text.toLowerCase())
        );
        if (match) {
          select.value = match.value;
          select.dispatchEvent(new Event("change", { bubbles: true }));
          return;
        }
      }
    },
    selector,
    textFragment
  );
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ─── Main Handler ─────────────────────────────────────────────────────────────

module.exports = async function handler(req, res) {
  // Security: only accept calls from Vercel's cron system or with the correct secret
  const authHeader = req.headers["authorization"];
  const isVercelCron = req.headers["x-vercel-cron"] === "1";
  const isAuthorized = authHeader === `Bearer ${process.env.CRON_SECRET}`;

  if (!isVercelCron && !isAuthorized && process.env.NODE_ENV !== "development") {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const startTime = Date.now();
  let browser;

  try {
    console.log("═══════════════════════════════════════════════════");
    console.log(`[Start] Visa check run at ${new Date().toISOString()}`);
    console.log("═══════════════════════════════════════════════════");

    browser = await launchBrowser();
    const page = await newPage(browser);

    // ── Login ──
    await login(page);

    // ── Check Calendar ──
    const availableDates = await checkCalendarForAvailability(page);

    if (availableDates.length === 0) {
      console.log("[Result] No available dates in target window (May 5–14)");
      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
      return res.status(200).json({
        status: "no_slots",
        message: "No available dates found in May 5–14",
        checkedAt: new Date().toISOString(),
        elapsed: `${elapsed}s`,
      });
    }

    // Sort: ideal before acceptable, earlier date first
    availableDates.sort((a, b) => {
      if (a.priority !== b.priority) return a.priority === "ideal" ? -1 : 1;
      return a.day - b.day;
    });

    const best = availableDates[0];
    const dateLabel = `May ${best.day}, 2026 (${best.priority})`;

    console.log(`[Result] 🟢 Best available date: ${dateLabel}`);

    // ── Notify ──
    await sendWhatsApp(
      `🇮🇹 *ITALY VISA SLOT AVAILABLE!*\n\n` +
        `📅 *Date:* ${dateLabel}\n` +
        `⏰ *Time:* 09:00 – 13:00\n` +
        `🏛️ *Embassy:* Italian Embassy, Lusaka\n\n` +
        (CONFIG.autoBook
          ? `⏳ Attempting to auto-book now...`
          : `⚠️ AUTO_BOOK is OFF — please book manually:\nhttps://prenotami.esteri.it/`)
    );

    if (!CONFIG.autoBook) {
      return res.status(200).json({
        status: "slot_found_notify_only",
        date: dateLabel,
        url: CONFIG.urls.calendar,
      });
    }

    // ── Auto-Book ──
    try {
      await bookDate(page, best.day);

      await sendWhatsApp(
        `✅ *BOOKING CONFIRMED!*\n\n` +
          `Your Italian Schengen visa appointment has been booked!\n\n` +
          `📅 *Date:* ${dateLabel}\n` +
          `⏰ *Time:* 09:00 – 13:00\n` +
          `🏛️ *Italian Embassy, Lusaka*\n\n` +
          `Please check *${CONFIG.credentials.username}* for a confirmation email.\n\n` +
          `_Bring all required documents on the day._`
      );

      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
      return res.status(200).json({
        status: "booked",
        date: dateLabel,
        bookedAt: new Date().toISOString(),
        elapsed: `${elapsed}s`,
      });
    } catch (bookingErr) {
      console.error(`[Booking] ❌ Auto-booking failed: ${bookingErr.message}`);

      await sendWhatsApp(
        `⚠️ *SLOT FOUND BUT AUTO-BOOKING FAILED*\n\n` +
          `Date: ${dateLabel}\n\n` +
          `Please *book manually RIGHT NOW* before someone else takes it:\n` +
          `👉 https://prenotami.esteri.it/\n\n` +
          `Error: ${bookingErr.message}`
      );

      return res.status(200).json({
        status: "slot_found_booking_failed",
        date: dateLabel,
        error: bookingErr.message,
      });
    }
  } catch (err) {
    console.error(`[Fatal] ${err.message}\n${err.stack}`);

    // Only alert on unexpected failures, not routine "no slots"
    if (!err.message.includes("No available")) {
      await sendWhatsApp(
        `🔴 *Visa Checker Error*\n\n` +
          `The appointment checker ran into an error:\n` +
          `${err.message}\n\n` +
          `Please check the Vercel logs.`
      ).catch(() => {});
    }

    return res.status(500).json({ error: err.message });
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
    console.log(
      `[End] Run completed in ${((Date.now() - startTime) / 1000).toFixed(1)}s`
    );
  }
};
