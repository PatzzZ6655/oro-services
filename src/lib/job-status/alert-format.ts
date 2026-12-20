import { siteUrl } from "@/lib/content";
import { mapsHref } from "@/lib/jobs-app/address";
import { normalisePropertyAddress } from "@/lib/jobs-app/job-place";

/**
 * LUM-82 prepared change. Default OFF.
 * TELEGRAM_ALERT_TIDY=1 restyles the platform's own Telegram alerts (chase, keys, waiting,
 * opportunity, visit) to: emoji + bold title, at most two detail lines, links hidden behind
 * the address or buttons, link previews off, URL buttons for 📍地图 / 💬短信.
 * With the flag unset every message is byte-for-byte what it is today.
 */
export function alertTidyEnabled(env: object = process.env): boolean {
  const raw = (env as { TELEGRAM_ALERT_TIDY?: string }).TELEGRAM_ALERT_TIDY?.trim().toLowerCase() ?? "";
  return raw === "1" || raw === "true" || raw === "yes";
}

export type InlineButton = { text: string; url?: string; callback_data?: string };
export type Keyboard = { inline_keyboard: InlineButton[][] };

export function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Title line (emoji + bold) plus at most `maxDetails` detail lines. Empty details are dropped. */
export function tidyText(input: { emoji: string; title: string; details: readonly string[]; maxDetails?: number }): string {
  const head = [input.emoji.trim(), `<b>${escapeHtml(input.title.trim())}</b>`].filter(Boolean).join(" ");
  const details = input.details.map((line) => line.trim()).filter(Boolean).slice(0, input.maxDetails ?? 2);
  return [head, ...details].join("\n");
}

/** "📍 <a href=maps>address</a>" so the long Maps URL stays hidden behind the address. */
export function addressLine(address: string): string {
  const place = normalisePropertyAddress(address ?? "");
  if (!place) return "📍 （没有地址）";
  return `📍 <a href="${escapeHtml(mapsHref(place))}">${escapeHtml(place)}</a>`;
}

export function mapsButton(address: string): InlineButton | null {
  const place = normalisePropertyAddress(address ?? "");
  return place ? { text: "📍地图", url: mapsHref(place) } : null;
}

/** Opens the SMS reply page for the job. Opening it sends nothing. */
export function smsButton(input: { jobId?: string | null; business?: string | null; origin?: string }): InlineButton | null {
  const jobId = (input.jobId ?? "").trim();
  if (!jobId) return null;
  const origin = (input.origin ?? siteUrl).replace(/\/$/, "");
  const params = new URLSearchParams({ job: jobId });
  if (input.business === "emoro" || input.business === "emporo") params.set("business", input.business);
  return { text: "💬短信", url: `${origin}/internal/sms-reply?${params.toString()}` };
}

/** URL buttons on their own first row, then the message's existing action rows unchanged. */
export function withUrlRow(existing: Keyboard | undefined, urls: readonly (InlineButton | null)[]): Keyboard {
  const row = urls.filter((button): button is InlineButton => Boolean(button));
  const rows = existing?.inline_keyboard ?? [];
  return { inline_keyboard: row.length ? [row, ...rows] : [...rows] };
}

/** Fields every tidy alert adds: HTML, no link preview, optional silence. */
export function tidyFields(silent: boolean): Record<string, unknown> {
  return { parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...(silent ? { disable_notification: true } : {}) };
}
