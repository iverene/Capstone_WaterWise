import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { BrevoClient } from "@getbrevo/brevo";
import { getOtpExpiry } from "../config/auth.js";

const templatePath = join(dirname(fileURLToPath(import.meta.url)), "..", "templates", "otp.brevo.html");
let templatePromise;
let brevoClient;

function loadTemplate() {
  templatePromise ??= readFile(templatePath, "utf8").catch((error) => {
    templatePromise = undefined;
    throw error;
  });
  return templatePromise;
}

function escapeHtml(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character],
  );
}

function renderTemplate(template, params) {
  return template.replace(/{{\s*(?:params\.)?(\w+)\s*}}/g, (_, key) => {
    if (!Object.hasOwn(params, key)) throw new Error(`Missing OTP email parameter: ${key}`);
    return escapeHtml(params[key]);
  });
}

function getMailConfiguration() {
  const apiKey = process.env.BREVO_API_KEY;
  const fromEmail = process.env.BREVO_FROM_EMAIL;
  const fromName = process.env.BREVO_FROM_NAME?.trim() || "WaterWise";

  if (!apiKey || !fromEmail) {
    const error = new Error("Brevo transactional email is not configured.");
    error.statusCode = 500;
    throw error;
  }

  brevoClient ??= new BrevoClient({ apiKey });
  return { client: brevoClient, sender: { email: fromEmail, name: fromName } };
}

function getHostedTemplateId() {
  const raw = String(process.env.BREVO_TEMPLATE_OTP ?? "").trim();
  if (!raw) return null;
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) {
    throw new Error("BREVO_TEMPLATE_OTP must be a positive template ID or left unset.");
  }
  return id;
}

function getOtpExpiryLabel() {
  const duration = getOtpExpiry();
  // getOtpExpiry() returns numeric seconds or a validated duration string.
  // The year multiplier matches jsonwebtoken's duration-string interpretation.
  const unitMs = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000,
    w: 604800000, y: 31557600000 };
  let milliseconds;
  if (typeof duration === "number") {
    milliseconds = duration * 1000;
  } else {
    const [, amount, unit] = duration.trim().match(/^(\d+)\s*(ms|s|m|h|d|w|y)$/i);
    milliseconds = Number(amount) * unitMs[unit.toLowerCase()];
  }
  for (const [unit, size] of [["day", 86400000], ["hour", 3600000], ["minute", 60000], ["second", 1000]]) {
    if (milliseconds >= size && milliseconds % size === 0) {
      const count = milliseconds / size;
      return `${count} ${unit}${count === 1 ? "" : "s"}`;
    }
  }
  return `${milliseconds / 1000} seconds`;
}

// All flows use the same parameters and design. Hosted subjects/preview text
// remain editable in Brevo; the local fallback supplies its own subject/text.
async function sendOtpEmail({ email, otp, username, eyebrow, heading, codeLabel, intro, securityNote }) {
  const params = {
    username: String(username),
    otp_code: String(otp),
    year: String(new Date().getFullYear()),
    eyebrow,
    heading,
    code_label: codeLabel,
    intro,
    expiry_label: getOtpExpiryLabel(),
    security_note: securityNote,
  };
  const { client, sender } = getMailConfiguration();
  const templateId = getHostedTemplateId();
  if (templateId) {
    await client.transactionalEmails.sendTransacEmail({
      sender,
      to: [{ email }],
      templateId,
      params,
    });
    return;
  }

  const subject = `Your WaterWise ${codeLabel} is ${otp}`;
  const html = renderTemplate(await loadTemplate(), params);
  await client.transactionalEmails.sendTransacEmail({
    sender,
    to: [{ email }],
    subject,
    textContent: `${subject}\n\nHello ${params.username},\n\n${intro}\nThis code expires in ${params.expiry_label}.\n\n${securityNote}\n\nNever share this code with anyone.`,
    htmlContent: html,
  });
}

export async function sendPasswordResetOtp({ email, otp, username, purpose = "reset" }) {
  const changing = purpose === "change";
  return sendOtpEmail({
    email, otp, username: username || "WaterWise user",
    eyebrow: changing ? "Password Change" : "Password Reset",
    heading: changing ? "Your password change code" : "Your password reset code",
    codeLabel: changing ? "password change code" : "reset code",
    intro: changing
      ? "Use the verification code below to change your WaterWise account password."
      : "Use the verification code below to reset your WaterWise password.",
    securityNote: changing
      ? "If you did not request a password change, secure your account immediately. Your password will not change unless you enter this code."
      : "If you did not request a password reset, you can safely ignore this email. Your password will not change.",
  });
}

export async function sendAdminLoginOtp({ email, otp, username }) {
  return sendOtpEmail({
    email, otp, username: username || "Administrator",
    eyebrow: "Admin Sign-In",
    heading: "Admin sign-in verification",
    codeLabel: "admin sign-in code",
    intro: "Enter this verification code to finish signing in to the WaterWise admin portal.",
    securityNote: "If you did not try to sign in, change your password immediately and secure your administrator account.",
  });
}

export async function sendStaffActionOtp({ email, otp, username, actionLabel }) {
  return sendOtpEmail({
    email, otp, username: username || "Super Administrator",
    eyebrow: "Staff Management",
    heading: "Confirm staff management action",
    codeLabel: "staff action code",
    intro: `Use this verification code to ${actionLabel || "manage a staff account"}. This code can authorize only this action.`,
    securityNote: "If you did not request this action, secure your Super Admin account immediately and contact your system administrator.",
  });
}

export async function sendConsumerPasswordChangeOtp({ email, otp, username, consumerName }) {
  return sendOtpEmail({
    email, otp, username: username || "Administrator",
    eyebrow: "Resident Password",
    heading: "Confirm resident password change",
    codeLabel: "resident password change code",
    intro: `Enter this code to change the password for ${consumerName || "the resident"}. This code can authorize only this resident password change.`,
    securityNote: "If you did not request this action, secure your administrator account immediately.",
  });
}

export async function sendConsumerEmailChangeOtp({ email, otp, username }) {
  return sendOtpEmail({
    email, otp, username: username || "WaterWise resident",
    eyebrow: "Email Change",
    heading: "Verify your email change",
    codeLabel: "email change code",
    intro: "Enter this code in WaterWise to confirm access to your current email.",
    securityNote: "If you did not request this change, you can safely ignore this email.",
  });
}
