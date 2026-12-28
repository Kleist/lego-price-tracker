import nodemailer from "nodemailer";
import type { AlertEvent } from "../types.ts";

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
  to: string;
}

export function readSmtpConfig(
  env: NodeJS.ProcessEnv = process.env,
): SmtpConfig | null {
  const host = env.SMTP_HOST?.trim();
  const user = env.SMTP_USER?.trim();
  const pass = env.SMTP_PASS?.trim();
  const to = env.ALERT_EMAIL_TO?.trim();
  if (!host || !user || !pass || !to) {
    return null;
  }

  const port = Number.parseInt(env.SMTP_PORT?.trim() || "587", 10);
  const secure =
    env.SMTP_SECURE !== undefined
      ? env.SMTP_SECURE === "true"
      : port === 465;
  const from = env.ALERT_EMAIL_FROM?.trim() || user;

  return { host, port, secure, user, pass, from, to };
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function formatAlertEmail(events: AlertEvent[]): {
  subject: string;
  text: string;
  html: string;
} {
  const retiringCount = events.filter((e) => e.kind === "retiring_soon").length;
  const subject =
    retiringCount > 0
      ? `LEGO Tracker: ${retiringCount} Last Chance to Buy + ${events.length} alert(s)`
      : `LEGO Tracker: ${events.length} price/stock alert(s)`;

  const textLines = events.map((ev) => {
    const price = ev.minPriceDkk !== null ? `${ev.minPriceDkk} kr` : "N/A";
    const shops =
      ev.shopsInStock !== null ? `${ev.shopsInStock} DK shops` : "N/A";
    const lines = [
      `[${ev.interest.toUpperCase()}] ${ev.setNum} ${ev.name} (${ev.pieces} pcs)`,
      `  ${ev.summary}`,
      `  Lowest DK price: ${price} | In stock: ${shops}`,
      `  LEGO DK: ${ev.legoDkUrl}`,
    ];
    if (ev.pricerunnerUrl) {
      lines.push(`  PriceRunner: ${ev.pricerunnerUrl}`);
    }
    return lines.join("\n");
  });

  const rowsHtml = events
    .map((ev) => {
      const price = ev.minPriceDkk !== null ? `${ev.minPriceDkk} kr` : "—";
      const shops = ev.shopsInStock !== null ? String(ev.shopsInStock) : "—";
      const badgeColor =
        ev.kind === "retiring_soon"
          ? "#dc2626"
          : ev.kind === "low_stock"
            ? "#d97706"
            : "#16a34a";
      const prLinkHtml = ev.pricerunnerUrl
        ? ` · <a href="${escapeHtml(ev.pricerunnerUrl)}">PriceRunner DK</a>`
        : "";
      return `
        <tr>
          <td style="padding:10px;border-bottom:1px solid #e5e7eb;">
            <span style="display:inline-block;padding:2px 6px;border-radius:4px;background:${badgeColor};color:#fff;font-size:11px;font-weight:600;text-transform:uppercase;">${escapeHtml(ev.kind.replace("_", " "))}</span>
            <span style="display:inline-block;padding:2px 6px;border-radius:4px;background:#f3f4f6;color:#374151;font-size:11px;margin-left:4px;">${escapeHtml(ev.interest)}</span>
            <div style="font-weight:600;margin-top:4px;">${escapeHtml(ev.setNum)} — ${escapeHtml(ev.name)} (${ev.pieces.toLocaleString("en-US")} pcs)</div>
            <div style="color:#4b5563;font-size:13px;margin-top:2px;">${escapeHtml(ev.summary)}</div>
            <div style="font-size:12px;margin-top:4px;">
              <a href="${escapeHtml(ev.legoDkUrl)}">LEGO.com DK</a>${prLinkHtml}
            </div>
          </td>
          <td style="padding:10px;border-bottom:1px solid #e5e7eb;text-align:right;white-space:nowrap;font-weight:600;">${escapeHtml(price)}</td>
          <td style="padding:10px;border-bottom:1px solid #e5e7eb;text-align:right;white-space:nowrap;">${escapeHtml(shops)}</td>
        </tr>`;
    })
    .join("\n");

  const html = `
    <div style="font-family:system-ui,-apple-system,sans-serif;max-width:680px;margin:0 auto;color:#111827;">
      <h2 style="margin-bottom:8px;">LEGO Price &amp; Retirement Alerts</h2>
      <table style="width:100%;border-collapse:collapse;">
        <thead>
          <tr style="background:#f9fafb;text-align:left;font-size:12px;color:#6b7280;">
            <th style="padding:8px 10px;border-bottom:1px solid #e5e7eb;">Set &amp; Alert</th>
            <th style="padding:8px 10px;border-bottom:1px solid #e5e7eb;text-align:right;">DK Price</th>
            <th style="padding:8px 10px;border-bottom:1px solid #e5e7eb;text-align:right;">DK Shops</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
  `;

  return {
    subject,
    text: textLines.join("\n\n"),
    html,
  };
}

export async function sendAlertEmail(
  events: AlertEvent[],
  config: SmtpConfig,
): Promise<void> {
  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: {
      user: config.user,
      pass: config.pass,
    },
  });

  const { subject, text, html } = formatAlertEmail(events);
  await transporter.sendMail({
    from: config.from,
    to: config.to,
    subject,
    text,
    html,
  });
}
