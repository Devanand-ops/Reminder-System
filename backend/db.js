const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");

const backendRoot = __dirname;

function loadEnvFile() {
  const envPath = path.join(backendRoot, ".env");
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex === -1) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key && !(key in process.env)) {
      process.env[key] = value;
    }
  }
}

loadEnvFile();

const connectionUrl = process.env.DATABASE_URL || process.env.MYSQL_URL || "";
let parsedUrl = null;
if (connectionUrl) {
  try {
    parsedUrl = new URL(connectionUrl);
  } catch {
    throw new Error("Invalid DATABASE_URL / MYSQL_URL connection string.");
  }
}

const dbName =
  (parsedUrl && parsedUrl.pathname ? parsedUrl.pathname.replace(/^\/+/, "") : "") ||
  process.env.DB_NAME ||
  process.env.MYSQL_DATABASE ||
  process.env.MYSQLDATABASE ||
  "remindly";
if (!/^[a-zA-Z0-9_]+$/.test(dbName)) {
  throw new Error(`Invalid DB_NAME "${dbName}". Use only letters, numbers, and underscores.`);
}

const dbHost =
  (parsedUrl && parsedUrl.hostname) ||
  process.env.DB_HOST ||
  process.env.MYSQL_HOST ||
  process.env.MYSQLHOST ||
  "127.0.0.1";
const isLocalDbHost = ["127.0.0.1", "localhost", "::1"].includes(dbHost.toLowerCase());
const useSsl = process.env.DB_SSL
  ? process.env.DB_SSL === "true"
  : Boolean(parsedUrl && parsedUrl.searchParams.get("ssl-mode"));

const dbConfig = {
  host: dbHost,
  port: Number(
    (parsedUrl && parsedUrl.port) ||
    process.env.DB_PORT ||
    process.env.MYSQL_PORT ||
    process.env.MYSQLPORT ||
    3306
  ),
  user:
    (parsedUrl && parsedUrl.username ? decodeURIComponent(parsedUrl.username) : "") ||
    process.env.DB_USER ||
    process.env.MYSQL_USER ||
    process.env.MYSQLUSER ||
    "root",
  password:
    (parsedUrl && parsedUrl.password ? decodeURIComponent(parsedUrl.password) : "") ||
    (process.env.DB_PASSWORD ?? process.env.MYSQL_PASSWORD ?? process.env.MYSQLPASSWORD ?? ""),
  database: dbName,
  allowPublicKeyRetrieval: process.env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL
    ? process.env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL === "true"
    : isLocalDbHost,
  ssl: useSsl ? { rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED === "true" } : undefined
};

let pool = null;

function getLocalDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function normalizeDateKey(value) {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return value;
  }
  return getLocalDateKey(new Date());
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

function verifyPassword(password, storedHash) {
  if (typeof storedHash !== "string" || !storedHash.startsWith("scrypt$")) {
    return false;
  }
  const parts = storedHash.split("$");
  if (parts.length !== 3) return false;
  const [, salt, hex] = parts;
  const expected = Buffer.from(hex, "hex");
  const actual = crypto.scryptSync(password, salt, expected.length);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function formatReminderRow(row) {
  return {
    id: Number(row.id),
    title: row.title,
    message: row.message || "",
    category: row.category,
    time: row.time,
    date: normalizeDateKey(row.date),
    completed: Boolean(row.completed),
    emailNotified: Boolean(row.email_notified)
  };
}

async function seedUsers() {
  const [[userCountRow]] = await pool.query("SELECT COUNT(*) AS count FROM `users`");
  if (userCountRow.count > 0) return;

  const seedList = [
    { name: "Jordan Davis", email: "jordan@example.com", password: "password123" }
  ];
  const usersFile = path.join(backendRoot, "users.json");
  if (fs.existsSync(usersFile)) {
    try {
      const jsonUsers = JSON.parse(fs.readFileSync(usersFile, "utf8"));
      if (Array.isArray(jsonUsers)) {
        for (const entry of jsonUsers) {
          if (entry && entry.email && entry.password && entry.name) {
            seedList.push({
              name: String(entry.name).trim(),
              email: String(entry.email).trim().toLowerCase(),
              password: String(entry.password)
            });
          }
        }
      }
    } catch {
      // Ignore malformed legacy users.json
    }
  }

  for (const user of seedList) {
    await pool.execute(
      "INSERT IGNORE INTO `users` (`name`, `email`, `password_hash`) VALUES (?, ?, ?)",
      [user.name, user.email, hashPassword(user.password)]
    );
  }
}

async function getDefaultOwnerId() {
  const [jordanRows] = await pool.query(
    "SELECT `id` FROM `users` WHERE `email` = 'jordan@example.com' LIMIT 1"
  );
  if (jordanRows[0]) return jordanRows[0].id;
  const [firstRows] = await pool.query("SELECT `id` FROM `users` ORDER BY `id` ASC LIMIT 1");
  return firstRows[0] ? firstRows[0].id : null;
}

async function migrateRemindersUserId() {
  const [columns] = await pool.query("SHOW COLUMNS FROM `reminders` LIKE 'user_id'");
  if (columns.length > 0) return;

  const defaultUserId = await getDefaultOwnerId();
  await pool.query("ALTER TABLE `reminders` ADD COLUMN `user_id` INT NULL AFTER `id`");
  if (defaultUserId !== null) {
    await pool.execute("UPDATE `reminders` SET `user_id` = ? WHERE `user_id` IS NULL", [defaultUserId]);
  }
  await pool.query(`
    ALTER TABLE \`reminders\`
      MODIFY COLUMN \`user_id\` INT NOT NULL,
      ADD KEY \`idx_reminders_user_date_completed\` (\`user_id\`, \`date\`, \`completed\`),
      ADD CONSTRAINT \`fk_reminders_user\` FOREIGN KEY (\`user_id\`) REFERENCES \`users\`(\`id\`) ON DELETE CASCADE
  `);
}

async function seedReminders() {
  const [[reminderCountRow]] = await pool.query("SELECT COUNT(*) AS count FROM `reminders`");
  if (reminderCountRow.count > 0) return;

  const defaultUserId = await getDefaultOwnerId();
  if (defaultUserId === null) return;

  const todayKey = getLocalDateKey(new Date());
  let items = [
    { id: 1, title: "Schedule dentist appointment", category: "personal", time: "9:00 AM", date: todayKey, completed: false },
    { id: 2, title: "Submit quarterly report", category: "work", time: "11:30 AM", date: todayKey, completed: false },
    { id: 3, title: "Pick up prescription", category: "health", time: "2:00 PM", date: todayKey, completed: false },
    { id: 4, title: "Call Mom", category: "personal", time: "6:30 PM", date: todayKey, completed: false }
  ];
  const dataFile = path.join(backendRoot, "reminders.json");
  if (fs.existsSync(dataFile)) {
    try {
      const jsonReminders = JSON.parse(fs.readFileSync(dataFile, "utf8"));
      if (Array.isArray(jsonReminders) && jsonReminders.length > 0) {
        items = jsonReminders;
      }
    } catch {
      // Fall back to default reminders
    }
  }

  for (const item of items) {
    if (!item || !item.title) continue;
    await pool.execute(
      "INSERT IGNORE INTO `reminders` (`id`, `user_id`, `title`, `category`, `time`, `date`, `completed`) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [
        Number(item.id) || Date.now(),
        defaultUserId,
        String(item.title).trim().slice(0, 255),
        typeof item.category === "string" && item.category.trim() ? item.category.trim().slice(0, 40) : "personal",
        typeof item.time === "string" && item.time ? item.time.slice(0, 20) : "9:00 AM",
        normalizeDateKey(item.date),
        item.completed ? 1 : 0
      ]
    );
  }
}

async function initDatabase() {
  const adminConnection = await mysql.createConnection({
    host: dbConfig.host,
    port: dbConfig.port,
    user: dbConfig.user,
    password: dbConfig.password,
    allowPublicKeyRetrieval: dbConfig.allowPublicKeyRetrieval,
    ssl: dbConfig.ssl
  });

  try {
    await adminConnection.query(
      `CREATE DATABASE IF NOT EXISTS \`${dbConfig.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
  } catch (err) {
    // Some managed MySQL providers pre-create the database and restrict CREATE DATABASE
    if (err && err.code !== "ER_DBACCESS_DENIED_ERROR") {
      throw err;
    }
  } finally {
    await adminConnection.end();
  }

  pool = mysql.createPool({
    host: dbConfig.host,
    port: dbConfig.port,
    user: dbConfig.user,
    password: dbConfig.password,
    database: dbConfig.database,
    allowPublicKeyRetrieval: dbConfig.allowPublicKeyRetrieval,
    ssl: dbConfig.ssl,
    waitForConnections: true,
    connectionLimit: 10,
    dateStrings: true
  });

  await pool.query(`
    CREATE TABLE IF NOT EXISTS \`users\` (
      \`id\` INT NOT NULL AUTO_INCREMENT,
      \`name\` VARCHAR(120) NOT NULL,
      \`email\` VARCHAR(190) NOT NULL,
      \`password_hash\` VARCHAR(255) NOT NULL,
      \`created_at\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (\`id\`),
      UNIQUE KEY \`uq_users_email\` (\`email\`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await seedUsers();

  await pool.query(`
    CREATE TABLE IF NOT EXISTS \`sessions\` (
      \`token\` VARCHAR(64) NOT NULL,
      \`user_id\` INT NOT NULL,
      \`created_at\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (\`token\`),
      KEY \`idx_sessions_user_id\` (\`user_id\`),
      CONSTRAINT \`fk_sessions_user\` FOREIGN KEY (\`user_id\`) REFERENCES \`users\`(\`id\`) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS \`email_verifications\` (
      \`email\` VARCHAR(190) NOT NULL,
      \`code_hash\` VARCHAR(128) NOT NULL,
      \`expires_at\` DATETIME NOT NULL,
      \`verified\` TINYINT(1) NOT NULL DEFAULT 0,
      \`created_at\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (\`email\`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS \`password_resets\` (
      \`email\` VARCHAR(190) NOT NULL,
      \`code_hash\` VARCHAR(128) NOT NULL,
      \`expires_at\` DATETIME NOT NULL,
      \`verified\` TINYINT(1) NOT NULL DEFAULT 0,
      \`created_at\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (\`email\`)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS \`reminders\` (
      \`id\` BIGINT NOT NULL AUTO_INCREMENT,
      \`user_id\` INT NOT NULL,
      \`title\` VARCHAR(255) NOT NULL,
      \`message\` TEXT NULL,
      \`category\` VARCHAR(40) NOT NULL DEFAULT 'personal',
      \`time\` VARCHAR(20) NOT NULL DEFAULT '9:00 AM',
      \`date\` DATE NOT NULL,
      \`completed\` TINYINT(1) NOT NULL DEFAULT 0,
      \`email_notified\` TINYINT(1) NOT NULL DEFAULT 0,
      \`last_emailed_at\` DATETIME NULL DEFAULT NULL,
      \`created_at\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (\`id\`),
      KEY \`idx_reminders_user_date_completed\` (\`user_id\`, \`date\`, \`completed\`),
      CONSTRAINT \`fk_reminders_user\` FOREIGN KEY (\`user_id\`) REFERENCES \`users\`(\`id\`) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await migrateRemindersUserId();
  await migrateRemindersMessage();
  await migrateRemindersEmailNotified();
  await migrateRemindersLastEmailedAt();
  await migrateEmailVerificationsVerified();
  await seedReminders();
}

async function migrateRemindersMessage() {
  const [columns] = await pool.query("SHOW COLUMNS FROM `reminders` LIKE 'message'");
  if (columns.length > 0) return;
  await pool.query("ALTER TABLE `reminders` ADD COLUMN `message` TEXT NULL AFTER `title`");
}

async function migrateRemindersLastEmailedAt() {
  const [columns] = await pool.query("SHOW COLUMNS FROM `reminders` LIKE 'last_emailed_at'");
  if (columns.length > 0) return;
  await pool.query(
    "ALTER TABLE `reminders` ADD COLUMN `last_emailed_at` DATETIME NULL DEFAULT NULL AFTER `email_notified`"
  );
  await pool.query(
    "UPDATE `reminders` SET `last_emailed_at` = NOW() WHERE `email_notified` = 1 AND `last_emailed_at` IS NULL"
  );
}

async function migrateEmailVerificationsVerified() {
  const [columns] = await pool.query("SHOW COLUMNS FROM `email_verifications` LIKE 'verified'");
  if (columns.length > 0) return;
  await pool.query(
    "ALTER TABLE `email_verifications` ADD COLUMN `verified` TINYINT(1) NOT NULL DEFAULT 0 AFTER `expires_at`"
  );
}

async function migrateRemindersEmailNotified() {
  const [columns] = await pool.query("SHOW COLUMNS FROM `reminders` LIKE 'email_notified'");
  if (columns.length > 0) return;
  await pool.query(
    "ALTER TABLE `reminders` ADD COLUMN `email_notified` TINYINT(1) NOT NULL DEFAULT 0 AFTER `completed`"
  );
}

function hashVerificationCode(email, code) {
  return crypto
    .createHash("sha256")
    .update(`${email.toLowerCase()}:${String(code).trim()}`)
    .digest("hex");
}

const OTP_TABLES = new Set(["email_verifications", "password_resets"]);

function assertOtpTable(table) {
  if (!OTP_TABLES.has(table)) {
    throw new Error(`Invalid OTP table: ${table}`);
  }
  return table;
}

async function saveOtpRecord(table, email, code) {
  const t = assertOtpTable(table);
  const codeHash = hashVerificationCode(email, code);
  await pool.execute(
    `INSERT INTO \`${t}\` (\`email\`, \`code_hash\`, \`expires_at\`, \`verified\`)
     VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 10 MINUTE), 0)
     ON DUPLICATE KEY UPDATE \`code_hash\` = VALUES(\`code_hash\`), \`expires_at\` = VALUES(\`expires_at\`), \`verified\` = 0`,
    [email, codeHash]
  );
}

async function checkOtpRecord(table, email, code) {
  const t = assertOtpTable(table);
  const trimmedCode = String(code || "").trim();
  if (!/^\d{6}$/.test(trimmedCode)) {
    return { ok: false, error: "Enter the 6-digit verification code sent to your email." };
  }
  const [rows] = await pool.execute(
    `SELECT \`code_hash\`, (\`expires_at\` > NOW()) AS \`not_expired\` FROM \`${t}\` WHERE \`email\` = ? LIMIT 1`,
    [email]
  );
  const record = rows[0];
  if (!record) {
    return { ok: false, error: "Request a verification code first." };
  }
  if (!record.not_expired) {
    await pool.execute(`DELETE FROM \`${t}\` WHERE \`email\` = ?`, [email]);
    return { ok: false, error: "Verification code expired. Request a new code." };
  }
  const expected = Buffer.from(record.code_hash, "hex");
  const actual = Buffer.from(hashVerificationCode(email, trimmedCode), "hex");
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    return { ok: false, error: "Invalid verification code." };
  }
  return { ok: true };
}

async function verifyOtpOnlyRecord(table, email, code) {
  const t = assertOtpTable(table);
  const check = await checkOtpRecord(t, email, code);
  if (!check.ok) return check;
  await pool.execute(
    `UPDATE \`${t}\` SET \`verified\` = 1, \`expires_at\` = DATE_ADD(NOW(), INTERVAL 15 MINUTE) WHERE \`email\` = ?`,
    [email]
  );
  return { ok: true };
}

async function consumeOtpRecord(table, email, code) {
  const t = assertOtpTable(table);
  const [rows] = await pool.execute(
    `SELECT \`verified\`, (\`expires_at\` > NOW()) AS \`not_expired\` FROM \`${t}\` WHERE \`email\` = ? LIMIT 1`,
    [email]
  );
  const existing = rows[0];
  if (existing && existing.verified && existing.not_expired) {
    await pool.execute(`DELETE FROM \`${t}\` WHERE \`email\` = ?`, [email]);
    return { ok: true };
  }
  const check = await checkOtpRecord(t, email, code);
  if (!check.ok) return check;
  await pool.execute(`DELETE FROM \`${t}\` WHERE \`email\` = ?`, [email]);
  return { ok: true };
}

function saveEmailVerification(email, code) {
  return saveOtpRecord("email_verifications", email, code);
}

function verifyEmailCodeOnly(email, code) {
  return verifyOtpOnlyRecord("email_verifications", email, code);
}

function verifyAndConsumeEmailCode(email, code) {
  return consumeOtpRecord("email_verifications", email, code);
}

function savePasswordResetCode(email, code) {
  return saveOtpRecord("password_resets", email, code);
}

function verifyPasswordResetCodeOnly(email, code) {
  return verifyOtpOnlyRecord("password_resets", email, code);
}

async function resetPasswordWithVerifiedCode(email, code, newPassword) {
  const user = await findUserByEmail(email);
  if (!user) {
    return { ok: false, error: "No account found with this email address." };
  }
  const check = await consumeOtpRecord("password_resets", email, code);
  if (!check.ok) return check;

  const passwordHash = hashPassword(newPassword);
  await pool.execute("UPDATE `users` SET `password_hash` = ? WHERE `id` = ?", [passwordHash, user.id]);
  await pool.execute("DELETE FROM `sessions` WHERE `user_id` = ?", [user.id]);
  return { ok: true };
}

async function findUserByEmail(email) {
  const [rows] = await pool.execute(
    "SELECT `id`, `name`, `email`, `password_hash` FROM `users` WHERE `email` = ? LIMIT 1",
    [email]
  );
  return rows[0] || null;
}

async function findUsersByName(name) {
  const [rows] = await pool.execute(
    "SELECT `id`, `name`, `email`, `password_hash` FROM `users` WHERE LOWER(`name`) = LOWER(?)",
    [name]
  );
  return rows;
}

async function createUser({ name, email, password }) {
  const passwordHash = hashPassword(password);
  const [result] = await pool.execute(
    "INSERT INTO `users` (`name`, `email`, `password_hash`) VALUES (?, ?, ?)",
    [name, email, passwordHash]
  );
  return { id: Number(result.insertId), email, name };
}

async function verifyUserCredentials(identifier, password) {
  const clean = typeof identifier === "string" ? identifier.trim() : "";
  if (!clean || typeof password !== "string" || !password) return null;

  const byEmail = await findUserByEmail(clean.toLowerCase());
  if (byEmail && verifyPassword(password, byEmail.password_hash)) {
    return { id: Number(byEmail.id), email: byEmail.email, name: byEmail.name };
  }

  if (!clean.includes("@")) {
    const byName = await findUsersByName(clean);
    for (const user of byName) {
      if (verifyPassword(password, user.password_hash)) {
        return { id: Number(user.id), email: user.email, name: user.name };
      }
    }
  }
  return null;
}

async function createSession(userId) {
  const token = crypto.randomBytes(32).toString("hex");
  await pool.execute(
    "INSERT INTO `sessions` (`token`, `user_id`) VALUES (?, ?)",
    [token, userId]
  );
  return token;
}

async function getUserBySessionToken(token) {
  if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return null;
  const [rows] = await pool.execute(
    `SELECT u.\`id\`, u.\`name\`, u.\`email\`
     FROM \`sessions\` s
     INNER JOIN \`users\` u ON u.\`id\` = s.\`user_id\`
     WHERE s.\`token\` = ?
     LIMIT 1`,
    [token]
  );
  return rows[0] ? { id: Number(rows[0].id), name: rows[0].name, email: rows[0].email } : null;
}

async function deleteSessionToken(token) {
  if (typeof token !== "string" || !token) return;
  await pool.execute("DELETE FROM `sessions` WHERE `token` = ?", [token]);
}

async function listReminders(userId) {
  const [rows] = await pool.execute(
    "SELECT `id`, `title`, `message`, `category`, `time`, `date`, `completed`, `email_notified` FROM `reminders` WHERE `user_id` = ? ORDER BY `id` DESC",
    [userId]
  );
  return rows.map(formatReminderRow);
}

async function getReminderById(userId, id) {
  const [rows] = await pool.execute(
    "SELECT `id`, `title`, `message`, `category`, `time`, `date`, `completed`, `email_notified` FROM `reminders` WHERE `id` = ? AND `user_id` = ? LIMIT 1",
    [id, userId]
  );
  return rows[0] ? formatReminderRow(rows[0]) : null;
}

async function createReminder(userId, { title, message, category, time, date, completed }) {
  const cleanTitle = title.trim().slice(0, 255);
  const cleanMessage = typeof message === "string" ? message.trim().slice(0, 1000) : "";
  const cleanCategory =
    typeof category === "string" && category.trim() ? category.trim().slice(0, 40) : "personal";
  const cleanTime = typeof time === "string" && time ? time.slice(0, 20) : "9:00 AM";
  const cleanDate = normalizeDateKey(date);
  const cleanCompleted = completed ? 1 : 0;

  const [result] = await pool.execute(
    "INSERT INTO `reminders` (`user_id`, `title`, `message`, `category`, `time`, `date`, `completed`) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [userId, cleanTitle, cleanMessage || null, cleanCategory, cleanTime, cleanDate, cleanCompleted]
  );

  return {
    id: Number(result.insertId),
    title: cleanTitle,
    message: cleanMessage,
    category: cleanCategory,
    time: cleanTime,
    date: cleanDate,
    completed: Boolean(cleanCompleted),
    emailNotified: false
  };
}

async function updateReminder(userId, id, payload) {
  const fields = [];
  const values = [];

  if (Object.prototype.hasOwnProperty.call(payload, "title") && typeof payload.title === "string") {
    const trimmed = payload.title.trim();
    if (trimmed) {
      fields.push("`title` = ?");
      values.push(trimmed.slice(0, 255));
    }
  }
  if (Object.prototype.hasOwnProperty.call(payload, "message") && typeof payload.message === "string") {
    const trimmed = payload.message.trim().slice(0, 1000);
    fields.push("`message` = ?");
    values.push(trimmed || null);
  }
  if (Object.prototype.hasOwnProperty.call(payload, "category") && typeof payload.category === "string") {
    const trimmed = payload.category.trim();
    if (trimmed) {
      fields.push("`category` = ?");
      values.push(trimmed.slice(0, 40));
    }
  }
  if (Object.prototype.hasOwnProperty.call(payload, "time") && typeof payload.time === "string") {
    if (payload.time.trim()) {
      fields.push("`time` = ?");
      values.push(payload.time.trim().slice(0, 20));
    }
  }
  if (
    Object.prototype.hasOwnProperty.call(payload, "date") &&
    typeof payload.date === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(payload.date)
  ) {
    fields.push("`date` = ?");
    values.push(payload.date);
  }
  if (Object.prototype.hasOwnProperty.call(payload, "completed")) {
    fields.push("`completed` = ?");
    values.push(payload.completed ? 1 : 0);
  }
  if (
    Object.prototype.hasOwnProperty.call(payload, "date") ||
    Object.prototype.hasOwnProperty.call(payload, "time")
  ) {
    fields.push("`email_notified` = 0");
    fields.push("`last_emailed_at` = NULL");
  }

  if (fields.length > 0) {
    values.push(id, userId);
    const [result] = await pool.execute(
      `UPDATE \`reminders\` SET ${fields.join(", ")} WHERE \`id\` = ? AND \`user_id\` = ?`,
      values
    );
    if (result.affectedRows === 0) return null;
  }

  const [rows] = await pool.execute(
    "SELECT `id`, `title`, `message`, `category`, `time`, `date`, `completed`, `email_notified` FROM `reminders` WHERE `id` = ? AND `user_id` = ? LIMIT 1",
    [id, userId]
  );
  return rows[0] ? formatReminderRow(rows[0]) : null;
}

async function deleteReminder(userId, id) {
  const [result] = await pool.execute(
    "DELETE FROM `reminders` WHERE `id` = ? AND `user_id` = ?",
    [id, userId]
  );
  return result.affectedRows > 0;
}

async function listDueEmailReminders(todayKey) {
  const [rows] = await pool.execute(
    `SELECT r.\`id\`, r.\`title\`, r.\`message\`, r.\`category\`, r.\`time\`, r.\`date\`, r.\`email_notified\`,
            (r.\`last_emailed_at\` IS NOT NULL) AS \`has_previous_email\`,
            (r.\`last_emailed_at\` IS NULL OR r.\`last_emailed_at\` <= DATE_SUB(NOW(), INTERVAL 1 HOUR)) AS \`ready_for_email\`,
            u.\`name\`, u.\`email\`
     FROM \`reminders\` r
     INNER JOIN \`users\` u ON u.\`id\` = r.\`user_id\`
     WHERE r.\`date\` <= ?
       AND r.\`completed\` = 0
       AND (r.\`last_emailed_at\` IS NULL OR r.\`last_emailed_at\` <= DATE_SUB(NOW(), INTERVAL 1 HOUR))`,
    [todayKey]
  );
  return rows.map((row) => ({
    id: Number(row.id),
    title: row.title,
    message: row.message || "",
    category: row.category,
    time: row.time,
    date: normalizeDateKey(row.date),
    isFollowUp: Boolean(row.has_previous_email || row.email_notified),
    readyForEmail: Boolean(row.ready_for_email),
    userName: row.name,
    userEmail: row.email
  }));
}

async function markReminderEmailNotified(id) {
  await pool.execute(
    "UPDATE `reminders` SET `email_notified` = 1, `last_emailed_at` = NOW() WHERE `id` = ?",
    [id]
  );
}

async function closeDatabase() {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

module.exports = {
  dbConfig,
  initDatabase,
  closeDatabase,
  findUserByEmail,
  findUsersByName,
  createUser,
  verifyUserCredentials,
  saveEmailVerification,
  verifyEmailCodeOnly,
  verifyAndConsumeEmailCode,
  savePasswordResetCode,
  verifyPasswordResetCodeOnly,
  resetPasswordWithVerifiedCode,
  createSession,
  getUserBySessionToken,
  deleteSessionToken,
  listReminders,
  getReminderById,
  createReminder,
  updateReminder,
  deleteReminder,
  listDueEmailReminders,
  markReminderEmailNotified
};
