// Morning Report delivery & local PC log-sync helper.
// Reads runs/kiln-profile.json (created by the Rust UI onboarding wizard or Settings)
// and delivers the Morning Report to the user's connected email/account, plus copies
// morning-report.md and night-shift.log to the user's chosen local PC directories.

import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { paths } from "./config.mjs";

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const crewRoot = resolve(here, "..");
const profilePath = join(paths.runs, "kiln-profile.json");

export function loadProfile() {
  if (!existsSync(profilePath)) return null;
  try {
    return JSON.parse(readFileSync(profilePath, "utf8"));
  } catch {
    return null;
  }
}

export function syncLocalCopies(profile) {
  const synced = [];
  if (!profile) return synced;

  if (profile.morningLogDir) {
    try {
      mkdirSync(profile.morningLogDir, { recursive: true });
      if (existsSync(paths.report)) {
        const destMd = join(profile.morningLogDir, "morning-report.md");
        copyFileSync(paths.report, destMd);
        synced.push(destMd);
      }
      if (existsSync(paths.reportJson)) {
        const destJson = join(profile.morningLogDir, "morning-report.json");
        copyFileSync(paths.reportJson, destJson);
        synced.push(destJson);
      }
    } catch (err) {
      synced.push(`error(morningLogDir): ${err.message}`);
    }
  }

  if (profile.runLogsDir && resolve(profile.runLogsDir) !== resolve(paths.runs)) {
    try {
      mkdirSync(profile.runLogsDir, { recursive: true });
      for (const [src, name] of [
        [paths.log, "night-shift.log"],
        [paths.jsonl, "night-shift.jsonl"],
        [paths.refusals, "refusals.jsonl"]
      ]) {
        if (existsSync(src)) {
          const dest = join(profile.runLogsDir, name);
          copyFileSync(src, dest);
          synced.push(dest);
        }
      }
    } catch (err) {
      synced.push(`error(runLogsDir): ${err.message}`);
    }
  }
  return synced;
}

function buildHtmlEmail(md, data) {
  const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const gate = data?.gate?.after ?? "unknown";
  const gateColor = gate === "OK" ? "#16A34A" : gate === "ERROR" ? "#DC2626" : "#D97706";
  return `<!doctype html>
<html><body style="font-family:Segoe UI,Inter,sans-serif;background:#0f141e;color:#e7ebf3;padding:24px;margin:0">
  <div style="max-width:680px;margin:0 auto;background:#131926;border:1px solid #263042;border-radius:12px;overflow:hidden">
    <div style="padding:18px 22px;border-bottom:1px solid #263042;display:flex;justify-content:space-between;align-items:center">
      <strong style="font-size:17px;color:#f59e0b">Kiln Night Shift — Morning Report</strong>
      <span style="background:${gateColor};color:#fff;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:600">Gate: ${esc(gate)}</span>
    </div>
    <div style="padding:20px 22px">
      <pre style="white-space:pre-wrap;font-family:Consolas,monospace;font-size:13px;line-height:1.55;color:#dbe2ef;margin:0">${esc(md)}</pre>
    </div>
    <div style="padding:12px 22px;border-top:1px solid #263042;font-size:11px;color:#8a93a5">
      Sent automatically by Kiln Night Shift Crew
    </div>
  </div>
</body></html>`;
}

export async function deliverReport({ testOnly = false, toEmail = "" } = {}) {
  const profile = loadProfile() ?? { deliveryMethod: "local", morningLogDir: "", runLogsDir: "" };
  if (toEmail && toEmail.includes("@")) {
    profile.email = toEmail.trim();
    if (!profile.deliveryMethod || profile.deliveryMethod === "local") {
      if (profile.resendApiKey || process.env.RESEND_API_KEY) profile.deliveryMethod = "resend";
      else if (profile.smtpUser || process.env.SMTP_USER) profile.deliveryMethod = "smtp";
    }
    try {
      mkdirSync(paths.runs, { recursive: true });
      writeFileSync(profilePath, JSON.stringify(profile, null, 2));
    } catch {}
  }

  const synced = syncLocalCopies(profile);
  const md = testOnly
    ? "# Kiln Night Shift — Test Morning Report\n\n> 🟢 **Connection verified.** Your morning report delivery is active.\n"
    : (existsSync(paths.report) ? readFileSync(paths.report, "utf8") : "# Morning report\n\nNo report generated yet.");
  const data = existsSync(paths.reportJson) ? JSON.parse(readFileSync(paths.reportJson, "utf8")) : {};
  const subject = testOnly
    ? "Kiln Night Shift: Test Connection Successful"
    : `Kiln Morning Report (${data.fixed ?? 0} fixed, ${data.refusals_total ?? 0} refused, Gate: ${data.gate?.after ?? "unknown"})`;

  const method = profile.deliveryMethod || "local";
  const mailtoUrl = profile.email
    ? `mailto:${encodeURIComponent(profile.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(md.slice(0, 1800))}`
    : null;

  if (method === "local") {
    return {
      ok: true,
      method: "local",
      synced,
      ...(mailtoUrl ? { to: profile.email, mailtoUrl } : {}),
      message: "Saved to local PC directories."
    };
  }

  if (method === "resend") {
    const apiKey = profile.resendApiKey || process.env.RESEND_API_KEY;
    if (!apiKey || !profile.email) {
      return { ok: false, method, synced, error: "Resend API key and recipient email are required." };
    }
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({
        from: profile.fromEmail || "Kiln Night Shift <onboarding@resend.dev>",
        to: [profile.email],
        subject,
        html: buildHtmlEmail(md, data),
        text: md
      })
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, method, synced, error: body.message || `HTTP ${res.status}` };
    return { ok: true, method, synced, id: body.id, to: profile.email };
  }

  if (method === "webhook") {
    let url = String(profile.webhookUrl || "").trim();
    if (!url) return { ok: false, method, synced, error: "Topic name (e.g. kiln-myrun) or Webhook URL is required." };
    if (!/^https?:\/\//i.test(url)) {
      url = `https://ntfy.sh/${encodeURIComponent(url.replace(/^ntfy\.sh\//i, ""))}`;
    }
    const isNtfy = /^https?:\/\/(www\.)?ntfy\.sh\//i.test(url);
    const res = isNtfy
      ? await fetch(url, {
          method: "POST",
          headers: { Title: subject, Tags: "night_with_stars,white_check_mark" },
          body: md.slice(0, 3500)
        })
      : await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            content: `**${subject}**\n\`\`\`\n${md.slice(0, 1800)}\n\`\`\``,
            text: `*${subject}*\n\`\`\`\n${md.slice(0, 2800)}\n\`\`\``,
            subject,
            markdown: md,
            summary: data,
            recipient: profile.email || profile.userName || "user"
          })
        });
    if (!res.ok) return { ok: false, method, synced, error: `Webhook returned HTTP ${res.status}` };
    return { ok: true, method, synced, to: url };
  }

  if (method === "smtp") {
    const smtpHost = String(profile.smtpHost || process.env.SMTP_HOST || "").trim();
    const smtpPort = Number(profile.smtpPort || process.env.SMTP_PORT || 587);
    const smtpUser = String(profile.smtpUser || process.env.SMTP_USER || "").trim();
    const smtpPass = String(profile.smtpPass || process.env.SMTP_PASS || "");
    const safeTo = String(profile.email || "").replace(/[\r\n]+/g, "").trim();
    const safeSubject = String(subject).replace(/[\r\n]+/g, " ").trim();
    if (!smtpHost || !smtpUser || !smtpPass || !safeTo || !Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535) {
      return { ok: false, method, synced, mailtoUrl, error: "Valid SMTP host, port, user, password/app-password, and recipient email are required." };
    }
    // Use PowerShell .NET SmtpClient on Windows (zero npm dependencies required).
    // Pass credentials and fields via env vars so secrets never appear in process command lines.
    const tempHtml = join(paths.runs, ".mail-body.html");
    writeFileSync(tempHtml, buildHtmlEmail(md, data));
    const ps = [
      "$ErrorActionPreference = 'Stop'",
      "$body = Get-Content -Raw -Encoding UTF8 $env:KILN_SMTP_BODY_PATH",
      "$msg = New-Object System.Net.Mail.MailMessage",
      "$msg.From = $env:KILN_SMTP_USER",
      "$msg.To.Add($env:KILN_SMTP_TO)",
      "$msg.Subject = $env:KILN_SMTP_SUBJECT",
      "$msg.IsBodyHtml = $true",
      "$msg.Body = $body",
      "$smtp = New-Object System.Net.Mail.SmtpClient($env:KILN_SMTP_HOST, [int]$env:KILN_SMTP_PORT)",
      "$smtp.EnableSsl = $true",
      "$smtp.Credentials = New-Object System.Net.NetworkCredential($env:KILN_SMTP_USER, $env:KILN_SMTP_PASS)",
      "$smtp.Send($msg)"
    ].join("; ");
    try {
      await execFileAsync("powershell", ["-NoProfile", "-Command", ps], {
        timeout: 20000,
        env: {
          ...process.env,
          KILN_SMTP_HOST: smtpHost,
          KILN_SMTP_PORT: String(smtpPort),
          KILN_SMTP_USER: smtpUser,
          KILN_SMTP_PASS: smtpPass,
          KILN_SMTP_TO: safeTo,
          KILN_SMTP_SUBJECT: safeSubject,
          KILN_SMTP_BODY_PATH: tempHtml
        }
      });
      return { ok: true, method, synced, to: safeTo };
    } catch (err) {
      return { ok: false, method, synced, mailtoUrl, error: String(err.stderr || err.message).slice(0, 300) };
    }
  }

  return { ok: false, method, synced, error: `Unknown delivery method: ${method}` };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  const testOnly = process.argv.includes("--test");
  const toIdx = process.argv.indexOf("--to");
  const toEmail = toIdx > -1 && process.argv[toIdx + 1] ? process.argv[toIdx + 1] : "";
  const result = await deliverReport({ testOnly, toEmail });
  console.log(JSON.stringify(result));
  process.exit(result.ok ? 0 : 1);
}
