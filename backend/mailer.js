const nodemailer = require("nodemailer");

function getSmtpConfig() {
  const user = (process.env.SMTP_USER || "").trim();
  let pass = process.env.SMTP_PASS || "";
  let host = (process.env.SMTP_HOST || "").trim();
  if (!host && user.toLowerCase().endsWith("@gmail.com")) {
    host = "smtp.gmail.com";
  }
  if (host === "smtp.gmail.com" && /^([a-z]{4}\s+){3}[a-z]{4}$/i.test(pass.trim())) {
    pass = pass.replace(/\s+/g, "");
  }
  const port = Number(process.env.SMTP_PORT || 587);
  const secure = process.env.SMTP_SECURE
    ? process.env.SMTP_SECURE === "true"
    : port === 465;
  const from = (process.env.SMTP_FROM || (user ? `Remindly <${user}>` : "")).trim();

  return { host, port, secure, user, pass, from };
}

function isSmtpConfigured() {
  const cfg = getSmtpConfig();
  return Boolean(cfg.host && cfg.user && cfg.pass);
}

function createTransporter() {
  const cfg = getSmtpConfig();
  if (!cfg.host || !cfg.user || !cfg.pass) {
    throw new Error("SMTP is not configured. Set SMTP_HOST, SMTP_USER, and SMTP_PASS in backend/.env.");
  }
  return nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: {
      user: cfg.user,
      pass: cfg.pass
    }
  });
}

async function sendMail({ to, subject, text, html }) {
  const cfg = getSmtpConfig();
  const transporter = createTransporter();
  return transporter.sendMail({
    from: cfg.from,
    to,
    subject,
    text,
    html
  });
}

async function sendVerificationCodeEmail({ to, name, code }) {
  const firstName = (name || "there").trim().split(" ")[0];
  return sendMail({
    to,
    subject: `${code} is your Remindly verification code`,
    text: `Hi ${firstName},\n\nYour Remindly verification code is: ${code}\n\nThis code expires in 10 minutes.\n\nIf you didn't request this, you can safely ignore this email.`,
    html: `
      <div style="font-family: 'DM Sans', Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; background: #fbfaf7; border-radius: 16px; color: #20242a;">
        <h2 style="margin: 0 0 8px; color: #ee765f;">Remindly</h2>
        <p style="margin: 0 0 16px;">Hi ${escapeEmailHtml(firstName)},</p>
        <p style="margin: 0 0 16px;">Use this verification code to confirm your email and create your account:</p>
        <div style="font-size: 28px; font-weight: 700; letter-spacing: 6px; padding: 14px 20px; background: #ffffff; border: 1px solid #ecebe8; border-radius: 12px; text-align: center; margin: 0 0 16px;">
          ${escapeEmailHtml(code)}
        </div>
        <p style="margin: 0; font-size: 13px; color: #74777a;">This code expires in 10 minutes.</p>
      </div>
    `
  });
}

async function sendPasswordResetCodeEmail({ to, name, code }) {
  const firstName = (name || "there").trim().split(" ")[0];
  return sendMail({
    to,
    subject: `${code} is your Remindly password reset code`,
    text: `Hi ${firstName},\n\nUse this OTP code to reset your Remindly password: ${code}\n\nThis code expires in 10 minutes.\n\nIf you didn't request a password reset, you can safely ignore this email.`,
    html: `
      <div style="font-family: 'DM Sans', Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; background: #fbfaf7; border-radius: 16px; color: #20242a;">
        <h2 style="margin: 0 0 8px; color: #ee765f;">Remindly Password Reset</h2>
        <p style="margin: 0 0 16px;">Hi ${escapeEmailHtml(firstName)},</p>
        <p style="margin: 0 0 16px;">Enter this 6-digit OTP code in Remindly to verify your identity and set a new password:</p>
        <div style="font-size: 28px; font-weight: 700; letter-spacing: 6px; padding: 14px 20px; background: #ffffff; border: 1px solid #ecebe8; border-radius: 12px; text-align: center; margin: 0 0 16px;">
          ${escapeEmailHtml(code)}
        </div>
        <p style="margin: 0; font-size: 13px; color: #74777a;">This code expires in 10 minutes.</p>
      </div>
    `
  });
}

async function sendWelcomeEmail({ to, name }) {
  const firstName = (name || "there").trim().split(" ")[0];
  return sendMail({
    to,
    subject: "Welcome to Remindly!",
    text: `Hi ${firstName},\n\nWelcome to Remindly! Your account is ready and your reminders are waiting for you.\n\nHave a bright, productive day!`,
    html: `
      <div style="font-family: 'DM Sans', Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; background: #fbfaf7; border-radius: 16px; color: #20242a;">
        <h2 style="margin: 0 0 10px; color: #ee765f;">Welcome to Remindly!</h2>
        <p style="margin: 0 0 12px;">Hi ${escapeEmailHtml(firstName)},</p>
        <p style="margin: 0 0 12px;">Your account is all set up. You can now add reminders, track your daily momentum, and receive reminder emails here.</p>
        <p style="margin: 0; font-size: 13px; color: #3b8d72; font-weight: 600;">You've got this!</p>
      </div>
    `
  });
}

async function sendReminderEmail({ to, name, title, message = "", category, time, date, isFollowUp = false }) {
  const firstName = (name || "there").trim().split(" ")[0];
  const cleanMessage = typeof message === "string" ? message.trim() : "";
  const subject = isFollowUp
    ? `Hourly Reminder: ${title} (Due ${date} at ${time})`
    : `Reminder: ${title} (${time})`;
  const introText = isFollowUp
    ? "This task is still incomplete. You'll receive hourly reminders until you mark it complete in Remindly:"
    : "here's a friendly heads-up:";
  const messageTextBlock = cleanMessage ? `\nMessage: ${cleanMessage}` : "";
  const messageHtmlBlock = cleanMessage
    ? `<p style="margin: 8px 0 10px; font-size: 14px; color: #3d434b; line-height: 1.5; white-space: pre-line;">${escapeEmailHtml(cleanMessage)}</p>`
    : "";
  return sendMail({
    to,
    subject,
    text: `Hi ${firstName},\n\n${isFollowUp ? "Hourly reminder — this task is still incomplete:" : "Friendly reminder from Remindly:"}\n\nTask: ${title}${messageTextBlock}\nList: ${category}\nDate: ${date}\nTime: ${time}\n\nMark it complete in Remindly to stop hourly reminders.`,
    html: `
      <div style="font-family: 'DM Sans', Arial, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; background: #fbfaf7; border-radius: 16px; color: #20242a;">
        <h2 style="margin: 0 0 8px; color: #ee765f;">${isFollowUp ? "Hourly Reminder" : "Remindly Reminder"}</h2>
        <p style="margin: 0 0 14px;">Hi ${escapeEmailHtml(firstName)}, ${escapeEmailHtml(introText)}</p>
        <div style="padding: 16px; background: #ffffff; border: 1px solid #ecebe8; border-radius: 12px; margin-bottom: 14px;">
          <div style="font-size: 16px; font-weight: 700; margin-bottom: 6px;">${escapeEmailHtml(title)}</div>
          ${messageHtmlBlock}
          <div style="font-size: 13px; color: #74777a;">${escapeEmailHtml(category)} • ${escapeEmailHtml(date)} • ${escapeEmailHtml(time)}</div>
        </div>
        <p style="margin: 0; font-size: 13px; color: #3b8d72; font-weight: 600;">Mark this task complete in Remindly whenever you're done — you've got this!</p>
      </div>
    `
  });
}

function escapeEmailHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function verifySmtp() {
  const transporter = createTransporter();
  return transporter.verify();
}

module.exports = {
  isSmtpConfigured,
  verifySmtp,
  sendVerificationCodeEmail,
  sendPasswordResetCodeEmail,
  sendWelcomeEmail,
  sendReminderEmail
};
