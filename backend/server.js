const http = require("http");
const crypto = require("crypto");
const dns = require("dns").promises;
const fs = require("fs");
const path = require("path");
const db = require("./db");
const mailer = require("./mailer");

const host =
  process.env.BIND_HOST ||
  (process.env.NODE_ENV === "production" ||
  process.env.RAILWAY_ENVIRONMENT ||
  process.env.RAILWAY_PROJECT_ID ||
  process.env.RENDER
    ? "0.0.0.0"
    : "127.0.0.1");
const preferredPort = Number(process.env.PORT) || 4173;
let port = preferredPort;
const backendRoot = __dirname;
const frontendRoot = path.resolve(backendRoot, "..", "frontend");
const root = frontendRoot;

function sendJson(response, status, body) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  response.end(JSON.stringify(body));
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      body += chunk;
      if (body.length > 100000) {
        reject(new Error("Request body too large"));
        request.destroy();
      }
    });
    request.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (error) {
        reject(new Error("Invalid JSON"));
      }
    });
  });
}

function getBearerToken(request) {
  const authHeader = request.headers.authorization || "";
  if (!authHeader.startsWith("Bearer ")) return null;
  return authHeader.slice(7).trim() || null;
}

function getLocalDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function isValidEmail(email) {
  if (typeof email !== "string") return false;
  const trimmed = email.trim();
  if (!trimmed || trimmed.length > 254) return false;
  const atIndex = trimmed.indexOf("@");
  if (atIndex <= 0 || atIndex !== trimmed.lastIndexOf("@")) return false;
  const local = trimmed.slice(0, atIndex);
  const domain = trimmed.slice(atIndex + 1);
  if (local.length > 64 || domain.length > 253) return false;
  if (local.startsWith(".") || local.endsWith(".") || local.includes("..")) return false;
  if (!/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local)) return false;
  const labels = domain.split(".");
  if (labels.length < 2) return false;
  for (const label of labels) {
    if (!label || label.length > 63) return false;
    if (label.startsWith("-") || label.endsWith("-")) return false;
    if (!/^[a-zA-Z0-9-]+$/.test(label)) return false;
  }
  const tld = labels[labels.length - 1];
  return /^[a-zA-Z]{2,24}$/.test(tld);
}

async function verifyEmailDomain(email) {
  const domain = email.split("@")[1];
  if (!domain) return false;
  const timeout = new Promise((resolve) => setTimeout(() => resolve({ timedOut: true }), 2500));
  const check = (async () => {
    try {
      const mx = await dns.resolveMx(domain);
      return Array.isArray(mx) && mx.some((record) => record && record.exchange && record.exchange.trim() !== "");
    } catch (err) {
      if (err && err.code === "ENOTFOUND") return false;
      if (err && err.code === "ENODATA") {
        try {
          const [a, aaaa] = await Promise.allSettled([dns.resolve4(domain), dns.resolve6(domain)]);
          return a.status === "fulfilled" || aaaa.status === "fulfilled";
        } catch {
          return false;
        }
      }
      // If DNS is unreachable/offline, do not falsely block valid syntax
      return true;
    }
  })();

  const result = await Promise.race([check, timeout]);
  return typeof result === "boolean" ? result : true;
}

function parseTimeToMinutes(timeStr) {
  if (typeof timeStr !== "string") return null;
  const match = timeStr.trim().match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!match) return null;
  const hour12 = Number(match[1]);
  const minute = Number(match[2]);
  const period = match[3].toUpperCase();
  if (hour12 < 1 || hour12 > 12 || minute < 0 || minute > 59) return null;
  const hour24 = period === "AM" ? (hour12 === 12 ? 0 : hour12) : (hour12 === 12 ? 12 : hour12 + 12);
  return hour24 * 60 + minute;
}

function getSignupPasswordError(password) {
  if (typeof password !== "string") return "Password is required";
  const missing = [];
  if (password.length < 6) missing.push("at least 6 characters");
  if (!/[A-Z]/.test(password)) missing.push("1 uppercase letter");
  if (!/[a-z]/.test(password)) missing.push("1 lowercase letter");
  if (!/[0-9]/.test(password)) missing.push("1 number");
  if (!/[^A-Za-z0-9\s]/.test(password)) missing.push("1 special character");
  return missing.length ? `Password must include ${missing.join(", ")}.` : null;
}

function validateFutureDateTime(dateValue, timeValue) {
  const now = new Date();
  const todayKey = getLocalDateKey(now);
  const dateKey = typeof dateValue === "string" && dateValue.trim() ? dateValue.trim() : todayKey;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
    return "Invalid reminder date";
  }
  if (dateKey < todayKey) {
    return "Reminder date cannot be before today";
  }

  const timeStr = typeof timeValue === "string" && timeValue.trim() ? timeValue.trim() : "9:00 AM";
  const slotMinutes = parseTimeToMinutes(timeStr);
  if (slotMinutes === null) {
    return "Invalid reminder time";
  }

  if (dateKey === todayKey) {
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    if (slotMinutes < nowMinutes) {
      return "Reminder time cannot be before the current time";
    }
  }
  return null;
}

async function handleApi(request, response, requestPath) {
  if (requestPath === "/api/health" && request.method === "GET") {
    sendJson(response, 200, {
      ok: true,
      database: db.dbConfig.database,
      smtpConfigured: mailer.isSmtpConfigured()
    });
    return;
  }

  if (requestPath === "/api/auth/check-email" && request.method === "POST") {
    const payload = await readJson(request);
    const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
    const smtpConfigured = mailer.isSmtpConfigured();
    if (!isValidEmail(email)) {
      sendJson(response, 200, {
        valid: false,
        exists: false,
        smtpConfigured,
        message: "Enter a valid email address (e.g. name@domain.com)"
      });
      return;
    }
    if (!(await verifyEmailDomain(email))) {
      sendJson(response, 200, {
        valid: false,
        exists: false,
        smtpConfigured,
        message: "This email domain cannot receive emails. Enter a real email address."
      });
      return;
    }
    const existing = await db.findUserByEmail(email);
    if (existing) {
      sendJson(response, 200, {
        valid: true,
        exists: true,
        smtpConfigured,
        message: "An account with this email already exists."
      });
      return;
    }
    sendJson(response, 200, {
      valid: true,
      exists: false,
      smtpConfigured,
      message: smtpConfigured
        ? "Email is available — click Send code to verify."
        : "Email is available"
    });
    return;
  }

  if (requestPath === "/api/auth/send-verification" && request.method === "POST") {
    const payload = await readJson(request);
    const name = typeof payload.name === "string" ? payload.name.trim() : "";
    const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
    if (!isValidEmail(email)) {
      sendJson(response, 400, { error: "Enter a valid email address" });
      return;
    }
    if (!(await verifyEmailDomain(email))) {
      sendJson(response, 400, { error: "This email domain cannot receive emails. Enter a real email address." });
      return;
    }
    const existing = await db.findUserByEmail(email);
    if (existing) {
      sendJson(response, 409, { error: "An account with this email already exists" });
      return;
    }
    if (!mailer.isSmtpConfigured()) {
      sendJson(response, 400, {
        error: "Email sending is not configured yet. Set SMTP_USER and SMTP_PASS in backend/.env.",
        smtpConfigured: false
      });
      return;
    }

    const code = String(crypto.randomInt(100000, 1000000));
    await db.saveEmailVerification(email, code);
    try {
      await mailer.sendVerificationCodeEmail({ to: email, name, code });
      sendJson(response, 200, { sent: true, message: `Verification code sent to ${email}` });
    } catch (error) {
      sendJson(response, 502, { error: `Unable to send email to ${email}: ${error.message}` });
    }
    return;
  }

  if (requestPath === "/api/auth/verify-code" && request.method === "POST") {
    const payload = await readJson(request);
    const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
    const code = typeof payload.code === "string" ? payload.code.trim() : "";
    if (!isValidEmail(email)) {
      sendJson(response, 400, { error: "Enter a valid email address" });
      return;
    }
    const result = await db.verifyEmailCodeOnly(email, code);
    if (!result.ok) {
      sendJson(response, 400, { error: result.error });
      return;
    }
    sendJson(response, 200, { verified: true, message: "OTP verified!" });
    return;
  }

  if (requestPath === "/api/auth/signup" && request.method === "POST") {
    const payload = await readJson(request);
    const name = typeof payload.name === "string" ? payload.name.trim() : "";
    const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
    const password = typeof payload.password === "string" ? payload.password : "";
    if (name.length < 2) {
      sendJson(response, 400, { error: "Name must be at least 2 characters" });
      return;
    }
    if (!isValidEmail(email)) {
      sendJson(response, 400, { error: "Enter a valid email address" });
      return;
    }
    if (!(await verifyEmailDomain(email))) {
      sendJson(response, 400, { error: "This email domain cannot receive emails. Enter a real email address." });
      return;
    }
    const passwordError = getSignupPasswordError(password);
    if (passwordError) {
      sendJson(response, 400, { error: passwordError });
      return;
    }

    const existing = await db.findUserByEmail(email);
    if (existing) {
      sendJson(response, 409, { error: "An account with this email already exists" });
      return;
    }

    if (mailer.isSmtpConfigured()) {
      const check = await db.verifyAndConsumeEmailCode(email, payload.verificationCode);
      if (!check.ok) {
        sendJson(response, 400, { error: check.error });
        return;
      }
    }

    try {
      const user = await db.createUser({ name, email, password });
      const token = await db.createSession(user.id);
      if (mailer.isSmtpConfigured()) {
        mailer.sendWelcomeEmail({ to: user.email, name: user.name }).catch((err) => {
          console.error(`Welcome email failed for ${user.email}: ${err.message}`);
        });
      }
      sendJson(response, 201, { ...user, token });
    } catch (error) {
      if (error.code === "ER_DUP_ENTRY") {
        sendJson(response, 409, { error: "An account with this email already exists" });
        return;
      }
      throw error;
    }
    return;
  }

  if (requestPath === "/api/auth/login" && request.method === "POST") {
    const payload = await readJson(request);
    const rawIdentifier = typeof payload.email === "string"
      ? payload.email
      : (typeof payload.username === "string" ? payload.username : "");
    const identifier = rawIdentifier.trim();
    const password = typeof payload.password === "string" ? payload.password : "";

    const user = await db.verifyUserCredentials(identifier, password);
    if (user) {
      const token = await db.createSession(user.id);
      sendJson(response, 200, { ...user, token });
      return;
    }
    sendJson(response, 401, { error: "Invalid email/username or password" });
    return;
  }

  if (requestPath === "/api/auth/forgot-password/send-code" && request.method === "POST") {
    const payload = await readJson(request);
    const rawIdentifier = typeof payload.email === "string"
      ? payload.email
      : (typeof payload.username === "string" ? payload.username : "");
    const identifier = rawIdentifier.trim();
    if (!identifier) {
      sendJson(response, 400, { error: "Enter your email address or username first." });
      return;
    }

    let user = null;
    if (identifier.includes("@")) {
      const normalized = identifier.toLowerCase();
      if (!isValidEmail(normalized)) {
        sendJson(response, 400, { error: "Enter a valid email address." });
        return;
      }
      user = await db.findUserByEmail(normalized);
      if (!user) {
        sendJson(response, 404, { error: "No account found with this email address." });
        return;
      }
    } else {
      const matches = await db.findUsersByName(identifier);
      if (matches.length === 0) {
        sendJson(response, 404, { error: "No account found with this username." });
        return;
      }
      if (matches.length > 1) {
        sendJson(response, 400, {
          error: "Multiple accounts share this name. Sign in using your email address first."
        });
        return;
      }
      user = matches[0];
    }

    if (!mailer.isSmtpConfigured()) {
      sendJson(response, 400, {
        error: "Email sending is not configured yet. Set SMTP_USER and SMTP_PASS in backend/.env."
      });
      return;
    }

    const targetEmail = user.email.toLowerCase();
    const code = String(crypto.randomInt(100000, 1000000));
    await db.savePasswordResetCode(targetEmail, code);
    try {
      await mailer.sendPasswordResetCodeEmail({ to: user.email, name: user.name, code });
      sendJson(response, 200, { sent: true, email: targetEmail, message: `OTP sent to ${user.email}` });
    } catch (error) {
      sendJson(response, 502, { error: `Unable to send OTP email to ${user.email}: ${error.message}` });
    }
    return;
  }

  if (requestPath === "/api/auth/forgot-password/verify-code" && request.method === "POST") {
    const payload = await readJson(request);
    const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
    const code = typeof payload.code === "string" ? payload.code.trim() : "";
    if (!isValidEmail(email)) {
      sendJson(response, 400, { error: "Enter a valid email address." });
      return;
    }
    const result = await db.verifyPasswordResetCodeOnly(email, code);
    if (!result.ok) {
      sendJson(response, 400, { error: result.error });
      return;
    }
    sendJson(response, 200, { verified: true, message: "OTP verified! Set your new password." });
    return;
  }

  if (requestPath === "/api/auth/forgot-password/reset" && request.method === "POST") {
    const payload = await readJson(request);
    const email = typeof payload.email === "string" ? payload.email.trim().toLowerCase() : "";
    const code = typeof payload.code === "string" ? payload.code.trim() : "";
    const newPassword = typeof payload.newPassword === "string" ? payload.newPassword : "";
    if (!isValidEmail(email)) {
      sendJson(response, 400, { error: "Enter a valid email address." });
      return;
    }
    const passwordError = getSignupPasswordError(newPassword);
    if (passwordError) {
      sendJson(response, 400, { error: passwordError });
      return;
    }
    const result = await db.resetPasswordWithVerifiedCode(email, code, newPassword);
    if (!result.ok) {
      sendJson(response, 400, { error: result.error });
      return;
    }
    sendJson(response, 200, { reset: true, message: "Password updated! You can now sign in." });
    return;
  }

  if (requestPath === "/api/auth/logout" && request.method === "POST") {
    const token = getBearerToken(request);
    if (token) {
      await db.deleteSessionToken(token);
    }
    sendJson(response, 200, { loggedOut: true });
    return;
  }

  const sendEmailMatch = requestPath.match(/^\/api\/reminders\/([^/]+)\/send-email$/);
  const match = sendEmailMatch || requestPath.match(/^\/api\/reminders(?:\/([^/]+))?$/);
  if (!match) {
    sendJson(response, 404, { error: "API route not found" });
    return;
  }

  const token = getBearerToken(request);
  const authUser = token ? await db.getUserBySessionToken(token) : null;
  if (!authUser) {
    sendJson(response, 401, { error: "Authentication required" });
    return;
  }

  const rawId = match[1];
  const id = rawId ? Number(rawId) : null;
  if (rawId !== undefined && (!Number.isInteger(id) || id <= 0)) {
    sendJson(response, 400, { error: "Invalid reminder ID" });
    return;
  }

  if (sendEmailMatch) {
    if (request.method !== "POST") {
      sendJson(response, 405, { error: "Method not allowed" });
      return;
    }
    if (!mailer.isSmtpConfigured()) {
      sendJson(response, 400, {
        error: "Email sending is not configured yet. Set SMTP_USER and SMTP_PASS in backend/.env."
      });
      return;
    }
    const reminder = await db.getReminderById(authUser.id, id);
    if (!reminder) {
      sendJson(response, 404, { error: "Reminder not found" });
      return;
    }
    try {
      await mailer.sendReminderEmail({
        to: authUser.email,
        name: authUser.name,
        title: reminder.title,
        message: reminder.message,
        category: reminder.category,
        time: reminder.time,
        date: reminder.date
      });
      await db.markReminderEmailNotified(id);
      sendJson(response, 200, { sent: true, to: authUser.email });
    } catch (error) {
      sendJson(response, 502, { error: `Unable to send reminder email: ${error.message}` });
    }
    return;
  }

  if (request.method === "GET" && !id) {
    const reminders = await db.listReminders(authUser.id);
    sendJson(response, 200, reminders);
    return;
  }

  if (request.method === "POST" && !id) {
    const payload = await readJson(request);
    if (!payload.title || typeof payload.title !== "string" || !payload.title.trim()) {
      sendJson(response, 400, { error: "Title is required" });
      return;
    }
    const dateTimeError = validateFutureDateTime(payload.date, payload.time);
    if (dateTimeError) {
      sendJson(response, 400, { error: dateTimeError });
      return;
    }

    const reminder = await db.createReminder(authUser.id, {
      title: payload.title,
      message: payload.message,
      category: payload.category,
      time: payload.time,
      date: payload.date,
      completed: payload.completed
    });
    sendJson(response, 201, reminder);
    processDueReminderEmails().catch(() => {});
    return;
  }

  if (id && ["PUT", "PATCH"].includes(request.method)) {
    const payload = await readJson(request);
    const hasDate = Object.prototype.hasOwnProperty.call(payload, "date");
    const hasTime = Object.prototype.hasOwnProperty.call(payload, "time");
    if (hasDate || hasTime) {
      const existing = await db.getReminderById(authUser.id, id);
      if (!existing) {
        sendJson(response, 404, { error: "Reminder not found" });
        return;
      }
      const dateTimeError = validateFutureDateTime(
        hasDate ? payload.date : existing.date,
        hasTime ? payload.time : existing.time
      );
      if (dateTimeError) {
        sendJson(response, 400, { error: dateTimeError });
        return;
      }
    }

    const updated = await db.updateReminder(authUser.id, id, payload);
    if (!updated) {
      sendJson(response, 404, { error: "Reminder not found" });
      return;
    }
    sendJson(response, 200, updated);
    if (hasDate || hasTime) {
      processDueReminderEmails().catch(() => {});
    }
    return;
  }

  if (id && request.method === "DELETE") {
    const deleted = await db.deleteReminder(authUser.id, id);
    if (!deleted) {
      sendJson(response, 404, { error: "Reminder not found" });
      return;
    }
    sendJson(response, 200, { deleted: true });
    return;
  }

  sendJson(response, 405, { error: "Method not allowed" });
}

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg"
};

const server = http.createServer(async (request, response) => {
  const requestPath = decodeURIComponent(request.url.split("?")[0]);

  if (requestPath.startsWith("/api/")) {
    try {
      await handleApi(request, response, requestPath);
    } catch (error) {
      const status = error.message === "Invalid JSON" || error.message === "Request body too large" ? 400 : 500;
      sendJson(response, status, { error: error.message });
    }
    return;
  }

  const relativePath = requestPath === "/" ? "index.html" : requestPath.replace(/^\/+/, "");
  const filePath = path.resolve(root, relativePath);

  if (!filePath.startsWith(root + path.sep)) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }

  fs.readFile(filePath, (error, data) => {
    if (error) {
      response.writeHead(error.code === "ENOENT" ? 404 : 500);
      response.end(error.code === "ENOENT" ? "Not found" : "Server error");
      return;
    }

    response.writeHead(200, {
      "Content-Type": contentTypes[path.extname(filePath).toLowerCase()] || "application/octet-stream"
    });
    response.end(data);
  });
});

function startServer() {
  server.once("error", (error) => {
    if (error.code === "EADDRINUSE" && !process.env.PORT) {
      port += 1;
      setImmediate(startServer);
      return;
    }

    console.error(`Unable to start Remindly: ${error.message}`);
    process.exitCode = 1;
  });

  server.listen(port, host, () => {
    server.removeAllListeners("error");
    console.log(`Remindly running at http://${host}:${port} (MySQL: ${db.dbConfig.database})`);
  });
}

let emailSchedulerRunning = false;
let emailSchedulerRerun = false;

async function processDueReminderEmails() {
  if (!mailer.isSmtpConfigured()) return;
  if (emailSchedulerRunning) {
    emailSchedulerRerun = true;
    return;
  }
  emailSchedulerRunning = true;
  try {
    do {
      emailSchedulerRerun = false;
      const now = new Date();
      const todayKey = getLocalDateKey(now);
      const nowMinutes = now.getHours() * 60 + now.getMinutes();
      const pending = await db.listDueEmailReminders(todayKey);
      for (const item of pending) {
        if (!item.userEmail || item.userEmail.endsWith("@example.com")) continue;
        if (item.date === todayKey) {
          const slotMinutes = parseTimeToMinutes(item.time);
          if (slotMinutes === null || slotMinutes > nowMinutes) continue;
        } else if (item.date > todayKey) {
          continue;
        }
        try {
          await mailer.sendReminderEmail({
            to: item.userEmail,
            name: item.userName,
            title: item.title,
            message: item.message,
            category: item.category,
            time: item.time,
            date: item.date,
            isFollowUp: item.isFollowUp
          });
          await db.markReminderEmailNotified(item.id);
          console.log(
            `${item.isFollowUp ? "Hourly follow-up" : "Reminder"} email sent for #${item.id} ("${item.title}") -> ${item.userEmail}`
          );
        } catch (err) {
          console.error(`Reminder email failed for #${item.id}: ${err.message}`);
        }
      }
    } while (emailSchedulerRerun);
  } finally {
    emailSchedulerRunning = false;
  }
}

async function initDatabaseWithRetry(retries = 6, delayMs = 2500) {
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      await db.initDatabase();
      return;
    } catch (error) {
      const transient = ["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "EAI_AGAIN", "PROTOCOL_CONNECTION_LOST"].includes(error && error.code);
      if (!transient || attempt === retries) throw error;
      console.warn(`MySQL not ready yet (attempt ${attempt}/${retries}): ${error.message}. Retrying...`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

initDatabaseWithRetry()
  .then(() => {
    startServer();
    if (mailer.isSmtpConfigured()) {
      mailer.verifySmtp()
        .then(() => {
          console.log("Reminder email scheduler active (hourly follow-ups until completed, checking every 10s)");
          const timer = setInterval(processDueReminderEmails, 10000);
          timer.unref();
          processDueReminderEmails().catch(() => {});
        })
        .catch((err) => {
          console.error(`SMTP connection failed (reminder emails disabled): ${err.message}`);
        });
    }
  })
  .catch((error) => {
    console.error(
      `Unable to connect to MySQL (${db.dbConfig.user}@${db.dbConfig.host}:${db.dbConfig.port}/${db.dbConfig.database}): ${error.message}`
    );
    console.error("Create backend/.env from backend/.env.example and set your MySQL credentials.");
    process.exitCode = 1;
  });
