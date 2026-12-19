/**
 * Outbound email over SMTP, used to deliver one-time signing links.
 *
 * The SMTP settings come from the environment, so a deployment without them
 * simply does not send (the caller still returns the shareable link). nodemailer
 * is pure JavaScript, so it bundles into a serverless function without native
 * dependencies.
 *
 * Environment:
 *   SMTP_HOST, SMTP_PORT (default 587), SMTP_SECURE ("true" for implicit TLS on
 *   465), SMTP_USER, SMTP_PASS, SMTP_FROM (e.g. "Airdeck Log <no-reply@...>").
 */

import nodemailer from "nodemailer";

export function emailConfigured(): boolean {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_FROM);
}

const ROLE_LABELS: Record<string, string> = {
  INSTRUCTOR: "instructor",
  EXAMINER: "examiner",
  SUPERVISING_PIC: "supervising pilot-in-command",
  ATO: "ATO",
  DTO: "DTO",
  HOT: "head of training",
  AIRPORT: "airport",
  OTHER: "authorised party",
};

export interface SignoffEmail {
  to: string;
  link: string;
  holderName: string;
  signerName: string;
  capacity: string;
  flight: { date: string; route: string; aircraft: string; total: string };
  replyTo?: string;
}

/**
 * A personalised, plain transactional message. A real greeting, the flight it
 * concerns, and a footer identifying the sender read as legitimate to spam
 * filters far better than a bare link, and give the signer the context they need.
 */
export async function sendSignoffEmail(m: SignoffEmail): Promise<boolean> {
  if (!emailConfigured()) return false;
  const role = ROLE_LABELS[m.capacity] ?? "authorised party";
  const greetingName = m.signerName?.trim() || "there";

  const text =
    `Hello ${greetingName},\n\n` +
    `${m.holderName} has asked you to countersign a flight logbook entry as ${role}.\n\n` +
    `Flight details:\n` +
    `  Date:     ${m.flight.date}\n` +
    `  Aircraft: ${m.flight.aircraft}\n` +
    `  Route:    ${m.flight.route}\n` +
    `  Total:    ${m.flight.total}\n\n` +
    `To review the entry and add your signature, open this link:\n${m.link}\n\n` +
    `The link works once and will expire. Please do not forward it: whoever opens it can sign. If you were not expecting this, you can ignore the message.\n\n` +
    `Sent by Airdeck Log on behalf of ${m.holderName}.`;

  const html =
    `<div style="font-family:system-ui,Arial,sans-serif;font-size:15px;color:#1a1a1a;line-height:1.5">` +
    `<p>Hello ${escapeHtml(greetingName)},</p>` +
    `<p>${escapeHtml(m.holderName)} has asked you to countersign a flight logbook entry as <strong>${escapeHtml(role)}</strong>.</p>` +
    `<table style="border-collapse:collapse;margin:12px 0">` +
    row("Date", m.flight.date) +
    row("Aircraft", m.flight.aircraft) +
    row("Route", m.flight.route) +
    row("Total", m.flight.total) +
    `</table>` +
    `<p><a href="${escapeHtml(m.link)}" style="color:#1a1a1a">Review the entry and add your signature</a></p>` +
    `<p style="color:#666;font-size:13px">The link works once and will expire. Please do not forward it: whoever opens it can sign. If you were not expecting this, you can ignore the message.</p>` +
    `<p style="color:#666;font-size:13px">Sent by Airdeck Log on behalf of ${escapeHtml(m.holderName)}.</p>` +
    `</div>`;

  try {
    const transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT ?? "587"),
      secure: process.env.SMTP_SECURE === "true",
      ...(process.env.SMTP_USER
        ? { auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS ?? "" } }
        : {}),
    });
    await transport.sendMail({
      from: process.env.SMTP_FROM,
      to: m.to,
      ...(m.replyTo ? { replyTo: m.replyTo } : {}),
      subject: `${m.holderName} asks you to countersign a flight on ${m.flight.date}`,
      text,
      html,
    });
    return true;
  } catch (err) {
    console.error("sign-off email failed:", err);
    return false;
  }
}

function row(label: string, value: string): string {
  return `<tr><td style="padding:2px 16px 2px 0;color:#666">${label}</td><td style="padding:2px 0">${escapeHtml(value)}</td></tr>`;
}

/**
 * The email that confirms a new account's address (FOCA 2.1.3). Like the sign-off
 * message it is a plain, personalised note rather than a bare link, which reads
 * as legitimate to spam filters. Returns false when SMTP is not configured.
 */
export async function sendVerificationEmail(m: { to: string; name: string; link: string }): Promise<boolean> {
  if (!emailConfigured()) return false;
  const greetingName = m.name?.trim() || "there";

  const text =
    `Hello ${greetingName},\n\n` +
    `Welcome to Airdeck Log. Please confirm this email address to activate your account.\n\n` +
    `Open this link to confirm (it is valid for 48 hours):\n${m.link}\n\n` +
    `If you did not create an account, you can ignore this message.\n\n` +
    `Sent by Airdeck Log.`;

  const html =
    `<div style="font-family:system-ui,Arial,sans-serif;font-size:15px;color:#1a1a1a;line-height:1.5">` +
    `<p>Hello ${escapeHtml(greetingName)},</p>` +
    `<p>Welcome to Airdeck Log. Please confirm this email address to activate your account.</p>` +
    `<p><a href="${m.link}" style="color:#1a1a1a">Confirm my email address</a></p>` +
    `<p style="color:#666;font-size:13px">The link is valid for 48 hours. If you did not create an account, you can ignore this message.</p>` +
    `<p style="color:#666;font-size:13px">Sent by Airdeck Log.</p>` +
    `</div>`;

  try {
    const transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT ?? "587"),
      secure: process.env.SMTP_SECURE === "true",
      ...(process.env.SMTP_USER
        ? { auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS ?? "" } }
        : {}),
    });
    await transport.sendMail({
      from: process.env.SMTP_FROM,
      to: m.to,
      subject: "Confirm your Airdeck Log email address",
      text,
      html,
    });
    return true;
  } catch (err) {
    console.error("verification email failed:", err);
    return false;
  }
}

/**
 * The email that carries a password reset link. The link is single-use and
 * time-limited. Returns false when SMTP is not configured.
 */
export async function sendPasswordResetEmail(m: { to: string; name: string; link: string }): Promise<boolean> {
  if (!emailConfigured()) return false;
  const greetingName = m.name?.trim() || "there";

  const text =
    `Hello ${greetingName},\n\n` +
    `We received a request to reset the password on your Airdeck Log account.\n\n` +
    `Open this link to choose a new password:\n${m.link}\n\n` +
    `The link works once and expires in an hour. If you did not ask for this, you can ignore the message and your password stays unchanged.\n\n` +
    `Sent by Airdeck Log.`;

  const html =
    `<div style="font-family:system-ui,Arial,sans-serif;font-size:15px;color:#1a1a1a;line-height:1.5">` +
    `<p>Hello ${escapeHtml(greetingName)},</p>` +
    `<p>We received a request to reset the password on your Airdeck Log account.</p>` +
    `<p><a href="${m.link}" style="color:#1a1a1a">Choose a new password</a></p>` +
    `<p style="color:#666;font-size:13px">The link works once and expires in an hour. If you did not ask for this, you can ignore the message and your password stays unchanged.</p>` +
    `<p style="color:#666;font-size:13px">Sent by Airdeck Log.</p>` +
    `</div>`;

  try {
    const transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT ?? "587"),
      secure: process.env.SMTP_SECURE === "true",
      ...(process.env.SMTP_USER
        ? { auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS ?? "" } }
        : {}),
    });
    await transport.sendMail({
      from: process.env.SMTP_FROM,
      to: m.to,
      subject: "Reset your Airdeck Log password",
      text,
      html,
    });
    return true;
  } catch (err) {
    console.error("password reset email failed:", err);
    return false;
  }
}

/**
 * Tells a signer that an entry they countersigned was edited, so the sign-off
 * was removed and the entry is open for them to review and sign again.
 */
export async function sendEntryReopenedEmail(m: {
  to: string;
  signerName: string;
  holderName: string;
  flight: { date: string; route: string; aircraft: string };
  link: string;
  changes: string[];
}): Promise<boolean> {
  if (!emailConfigured()) return false;
  const greetingName = m.signerName?.trim() || "there";
  const changeLines = m.changes.length ? m.changes : ["(no field-level differences detected)"];

  const text =
    `Hello ${greetingName},\n\n` +
    `${m.holderName} has edited a flight logbook entry that you had countersigned, so your sign-off has been removed and the entry needs to be signed again.\n\n` +
    `Flight details:\n` +
    `  Date:     ${m.flight.date}\n` +
    `  Aircraft: ${m.flight.aircraft}\n` +
    `  Route:    ${m.flight.route}\n\n` +
    `What changed:\n` +
    changeLines.map((c) => `  - ${c}`).join("\n") +
    `\n\n` +
    `To review the updated entry and add your signature, open this single-use link:\n${m.link}\n\n` +
    `The link works once and will expire. Sent by Airdeck Log on behalf of ${m.holderName}.`;

  const html =
    `<div style="font-family:system-ui,Arial,sans-serif;font-size:15px;color:#1a1a1a;line-height:1.5">` +
    `<p>Hello ${escapeHtml(greetingName)},</p>` +
    `<p>${escapeHtml(m.holderName)} has edited a flight logbook entry that you had countersigned, so your sign-off has been removed and the entry needs to be signed again.</p>` +
    `<table style="border-collapse:collapse;margin:12px 0">` +
    row("Date", m.flight.date) +
    row("Aircraft", m.flight.aircraft) +
    row("Route", m.flight.route) +
    `</table>` +
    `<p style="margin-bottom:4px"><strong>What changed</strong></p>` +
    `<ul style="margin:0 0 12px 0;padding-left:18px;color:#1a1a1a">` +
    changeLines.map((c) => `<li>${escapeHtml(c)}</li>`).join("") +
    `</ul>` +
    `<p><a href="${escapeHtml(m.link)}" style="display:inline-block;background:#2563eb;color:#fff;padding:9px 16px;border-radius:8px;text-decoration:none">Review and sign the entry</a></p>` +
    `<p style="color:#666;font-size:13px">The link works once and will expire. Sent by Airdeck Log on behalf of ${escapeHtml(m.holderName)}.</p>` +
    `</div>`;

  try {
    const transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT ?? "587"),
      secure: process.env.SMTP_SECURE === "true",
      ...(process.env.SMTP_USER
        ? { auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS ?? "" } }
        : {}),
    });
    await transport.sendMail({
      from: process.env.SMTP_FROM,
      to: m.to,
      subject: `A flight you signed on ${m.flight.date} was updated`,
      text,
      html,
    });
    return true;
  } catch (err) {
    console.error("entry-reopened email failed:", err);
    return false;
  }
}

/** Send a plain transactional message; false when SMTP is off or sending fails. */
async function sendPlain(m: { to: string; subject: string; text: string; html: string; what: string }): Promise<boolean> {
  if (!emailConfigured()) return false;
  try {
    const transport = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT ?? "587"),
      secure: process.env.SMTP_SECURE === "true",
      ...(process.env.SMTP_USER
        ? { auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS ?? "" } }
        : {}),
    });
    await transport.sendMail({ from: process.env.SMTP_FROM, to: m.to, subject: m.subject, text: m.text, html: m.html });
    return true;
  } catch (err) {
    console.error(`${m.what} email failed:`, err);
    return false;
  }
}

/**
 * Sent instead of a verification email when someone registers with an address
 * that already has an account, so the registration response can be identical
 * either way (no account enumeration) while the owner still learns what happened.
 */
export async function sendAccountExistsEmail(m: { to: string; name: string; loginLink: string; resetLink: string }): Promise<boolean> {
  const greetingName = m.name?.trim() || "there";
  const text =
    `Hello ${greetingName},\n\n` +
    `Someone (hopefully you) just tried to create an Airdeck Log account with this email address, but you already have one.\n\n` +
    `Sign in: ${m.loginLink}\n` +
    `Forgot your password? ${m.resetLink}\n\n` +
    `If this was not you, you can ignore this message; nothing has changed on your account.\n\n` +
    `Sent by Airdeck Log.`;
  const html =
    `<div style="font-family:system-ui,Arial,sans-serif;font-size:15px;color:#1a1a1a;line-height:1.5">` +
    `<p>Hello ${escapeHtml(greetingName)},</p>` +
    `<p>Someone (hopefully you) just tried to create an Airdeck Log account with this email address, but you already have one.</p>` +
    `<p><a href="${m.loginLink}" style="color:#1a1a1a">Sign in</a> &middot; <a href="${m.resetLink}" style="color:#1a1a1a">Reset your password</a></p>` +
    `<p style="color:#666;font-size:13px">If this was not you, you can ignore this message; nothing has changed on your account.</p>` +
    `<p style="color:#666;font-size:13px">Sent by Airdeck Log.</p>` +
    `</div>`;
  return sendPlain({ to: m.to, subject: "You already have an Airdeck Log account", text, html, what: "account-exists" });
}

/** Best-effort notice of a security-relevant change (MFA, password, sessions). */
export async function sendSecurityNoticeEmail(m: { to: string; name: string; change: string }): Promise<boolean> {
  const greetingName = m.name?.trim() || "there";
  const text =
    `Hello ${greetingName},\n\n` +
    `A security setting on your Airdeck Log account was just changed:\n  ${m.change}\n\n` +
    `If you made this change, no action is needed. If you did not, reset your password immediately and contact support.\n\n` +
    `Sent by Airdeck Log.`;
  const html =
    `<div style="font-family:system-ui,Arial,sans-serif;font-size:15px;color:#1a1a1a;line-height:1.5">` +
    `<p>Hello ${escapeHtml(greetingName)},</p>` +
    `<p>A security setting on your Airdeck Log account was just changed:</p>` +
    `<p><strong>${escapeHtml(m.change)}</strong></p>` +
    `<p style="color:#666;font-size:13px">If you made this change, no action is needed. If you did not, reset your password immediately and contact support.</p>` +
    `<p style="color:#666;font-size:13px">Sent by Airdeck Log.</p>` +
    `</div>`;
  return sendPlain({ to: m.to, subject: "Security change on your Airdeck Log account", text, html, what: "security-notice" });
}

/**
 * The one-time code for in-person signing (SIGNOFF_INPERSON_OTP=true), sent to
 * the address stored on the sign-off request.
 */
export async function sendSignoffCodeEmail(m: { to: string; signerName: string; code: string }): Promise<boolean> {
  const greetingName = m.signerName?.trim() || "there";
  const text =
    `Hello ${greetingName},\n\n` +
    `Your code to countersign the logbook entry in front of you is: ${m.code}\n\n` +
    `It is valid for 10 minutes. If you are not signing a logbook right now, do not share this code and ignore this message.\n\n` +
    `Sent by Airdeck Log.`;
  const html =
    `<div style="font-family:system-ui,Arial,sans-serif;font-size:15px;color:#1a1a1a;line-height:1.5">` +
    `<p>Hello ${escapeHtml(greetingName)},</p>` +
    `<p>Your code to countersign the logbook entry in front of you is:</p>` +
    `<p style="font-size:24px;font-weight:600;letter-spacing:4px">${escapeHtml(m.code)}</p>` +
    `<p style="color:#666;font-size:13px">It is valid for 10 minutes. If you are not signing a logbook right now, do not share this code and ignore this message.</p>` +
    `</div>`;
  return sendPlain({ to: m.to, subject: `Your Airdeck Log signing code: ${m.code}`, text, html, what: "sign-off code" });
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}
