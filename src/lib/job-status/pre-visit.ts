import type { Query } from "@/lib/jobs/queries";
import { siteUrl } from "@/lib/content";
import { businessLabel, type Business } from "@/lib/jobs-app/types";
import { mapsHref } from "@/lib/jobs-app/address";
import { normalisePropertyAddress } from "@/lib/jobs-app/job-place";
import { visitLabel } from "@/lib/platform/jobs/visits";
import { mapStatus } from "@/lib/job-status/map";
import { patAlertSeedId, postTelegram } from "@/lib/job-status/chase";
import { placeholderContactName, placeholderContactPhone } from "@/lib/platform/automations/flows";
import { addressLine, alertTidyEnabled, escapeHtml, mapsButton, smsButton, tidyText } from "@/lib/job-status/alert-format";
import { isTestJob, logSkippedNotTest, patAlertsRealJobs, patTelegramAllowed } from "@/lib/platform/test-job";

/** Not added to vercel.json. OpenClaw curls this every 15 minutes. */
export const proposedPreVisitCron = {
  path: "/api/platform/visit-alert",
  schedule: "*/15 * * * *",
  timezone: "Australia/Melbourne",
  enabled: false as const,
  hobby: "Vercel Hobby allows only daily cron jobs. This schedule is not in vercel.json.",
  openClaw: "TZ=Australia/Melbourne cron '*/15 * * * *' curl -fsS -H \"Authorization: Bearer $CRON_SECRET\" https://www.orosvc.com/api/platform/visit-alert",
};

const leadMinMs = 45 * 60 * 1000;
const leadMaxMs = 75 * 60 * 1000;
const dayMs = 24 * 60 * 60 * 1000;

export type VisitAlertWhen = { when: "now" | "24h"; reason: string };

/** A real visit whose start had already passed when real-job alerts were first turned on. */
export function visitBacklog(startMs: number, phones: readonly string[], seededAt: Date | null): boolean {
  if (!seededAt || phones.some((phone) => isTestJob(phone))) return false;
  return startMs < seededAt.getTime();
}

export function visitAlertWhen(startMs: number, nowMs: number, alerted: boolean, phones: readonly string[], seededAt: Date | null): VisitAlertWhen | null {
  if (alerted || visitBacklog(startMs, phones, seededAt)) return null;
  if (preVisitDue(startMs, nowMs)) return { when: "now", reason: "visit window open" };
  const opens = startMs - leadMaxMs;
  if (opens > nowMs && opens <= nowMs + dayMs) return { when: "24h", reason: "visit window opens within 24 hours" };
  return null;
}

export type VisitTenant = { name: string; phone: string };

/** Melbourne wall-clock start as UTC millis. A date with no clock is not a start time. */
export function melbourneStart(date: string, time: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  const clock = /^(\d{2}):(\d{2})$/.exec(time.trim());
  if (!match || !clock) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(clock[1]);
  const minute = Number(clock[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  for (const offset of [11, 10]) {
    const utc = Date.UTC(year, month - 1, day, hour - offset, minute);
    const parts = new Intl.DateTimeFormat("en-AU", {
      timeZone: "Australia/Melbourne",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(utc));
    const pick = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value ?? "");
    const wallHour = pick("hour") === 24 ? 0 : pick("hour");
    if (pick("year") === year && pick("month") === month && pick("day") === day && wallHour === hour && pick("minute") === minute) return utc;
  }
  return null;
}

export function scheduledStart(value: string): { date: string; time: string } | null {
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(value.trim());
  if (!match) return null;
  return { date: match[1]!, time: match[2]! };
}

/** About an hour before: the 45–75 minute window. Inclusive, so a 15-minute check cannot miss it. */
export function preVisitDue(startMs: number, nowMs: number): boolean {
  const lead = startMs - nowMs;
  return lead >= leadMinMs && lead <= leadMaxMs;
}

export function visibleVisitTenants(tenants: readonly VisitTenant[]): VisitTenant[] {
  return tenants.flatMap((tenant) => {
    const name = tenant.name.trim();
    const phone = tenant.phone.trim();
    if (!name && !phone) return [];
    if (name && placeholderContactName(name)) return [];
    if (phone && placeholderContactPhone(phone)) return [];
    return [{ name, phone }];
  });
}

function esc(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function preVisitText(input: {
  date: string;
  time: string;
  address: string;
  tenants: readonly VisitTenant[];
  status: string;
  business: Business;
}): string {
  const lines = [esc(visitLabel({ date: input.date, time: input.time }))];
  const place = normalisePropertyAddress(input.address);
  if (place) lines.push(`<a href="${esc(mapsHref(place))}">${esc(place)}</a>`);
  for (const person of visibleVisitTenants(input.tenants)) {
    const who = [person.name, person.phone].filter(Boolean).join(" — ");
    if (who) lines.push(esc(who));
  }
  const status = input.status.trim();
  const stage = mapStatus(status)?.mainLabel ?? "";
  if (stage && status && stage !== status) lines.push(esc(`${stage} · ${status}`));
  else if (status) lines.push(esc(status));
  lines.push(esc(businessLabel(input.business)));
  return lines.join("\n");
}

/** LUM-82 tidy layout (only when TELEGRAM_ALERT_TIDY=1). */
export function preVisitTidyText(input: {
  time: string;
  address: string;
  tenants: readonly VisitTenant[];
  status: string;
  business: Business;
}): string {
  const people = visibleVisitTenants(input.tenants)
    .map((person) => [person.name, person.phone].filter(Boolean).join(" — "))
    .filter(Boolean)
    .join("，");
  const status = input.status.trim();
  const stage = mapStatus(status)?.mainLabel ?? "";
  const statusLabel = stage && status && stage !== status ? `${stage} · ${status}` : status;
  const second = [people ? `👤 ${people}` : "", statusLabel, businessLabel(input.business)].filter(Boolean).join(" · ");
  const clock = /^(\d{1,2}):(\d{2})$/.exec(input.time.trim());
  return tidyText({
    emoji: "⏰",
    title: clock ? `约 1 小时后上门 · ${clock[1].padStart(2, "0")}:${clock[2]}` : "约 1 小时后上门",
    details: [addressLine(input.address), escapeHtml(second)],
  });
}

/** Opens SMS reply with Depart ready. The page does not send a message until Pat confirms it on his phone. */
export function preVisitKeyboard(input: { jobId: string; business?: string; origin?: string }): { inline_keyboard: { text: string; url: string }[][] } {
  const origin = (input.origin ?? siteUrl).replace(/\/$/, "");
  const params = new URLSearchParams({ job: input.jobId, depart: "1" });
  if (input.business === "emoro" || input.business === "emporo") params.set("business", input.business);
  return { inline_keyboard: [[{ text: "出发 Depart", url: `${origin}/internal/sms-reply?${params.toString()}` }]] };
}

type AlertRow = {
  visit_key: string;
  job_id: string;
  visit_date: string | null;
  visit_time: string | null;
  scheduled_at: string | null;
  business: string | null;
  address: string | null;
  status: string | null;
  contact_state: string | null;
  tenants: string | null;
  alerted_start: string | null;
};

export const visitAlertSql = `SELECT v.id AS visit_key, v.job_id, v.visit_date, v.visit_time, '' AS scheduled_at,
        j.business, j.address, COALESCE(NULLIF(j.status_raw, ''), NULLIF(j.status, ''), '') AS status, j.contact_state,
        COALESCE((SELECT string_agg(btrim(t.name) || chr(9) || COALESCE(t.phone, ''), E'\\n') FROM platform.job_tenants t WHERE t.job_id = v.job_id), '') AS tenants,
        COALESCE(a.alerted_start, '') AS alerted_start
      FROM platform.job_visits v
      JOIN platform.jobs j ON j.notion_id = v.job_id
      LEFT JOIN platform.visit_alerts a ON a.visit_key = v.id
      WHERE btrim(v.visit_time) <> ''
      UNION ALL
      SELECT 'scheduled:' || j.notion_id, j.notion_id, '', '', j.scheduled_at,
        j.business, j.address, COALESCE(NULLIF(j.status_raw, ''), NULLIF(j.status, ''), ''), j.contact_state,
        COALESCE((SELECT string_agg(btrim(t.name) || chr(9) || COALESCE(t.phone, ''), E'\\n') FROM platform.job_tenants t WHERE t.job_id = j.notion_id), ''),
        COALESCE(a.alerted_start, '')
      FROM platform.jobs j
      LEFT JOIN platform.visit_alerts a ON a.visit_key = 'scheduled:' || j.notion_id
      WHERE j.scheduled_at ~ '[0-9]{2}:[0-9]{2}'
        AND NOT EXISTS (SELECT 1 FROM platform.job_visits v WHERE v.job_id = j.notion_id AND btrim(v.visit_time) <> '')`;

function parseTenants(value: string): VisitTenant[] {
  return value.split("\n").flatMap((line) => {
    const [name = "", phone = ""] = line.split("\t");
    if (!name.trim() && !phone.trim()) return [];
    return [{ name: name.trim(), phone: phone.trim() }];
  });
}

function startOf(row: AlertRow): { date: string; time: string; ms: number } | null {
  const dated = row.visit_time?.trim()
    ? { date: row.visit_date ?? "", time: row.visit_time.trim() }
    : scheduledStart(row.scheduled_at ?? "");
  if (!dated) return null;
  const ms = melbourneStart(dated.date, dated.time);
  if (ms === null) return null;
  return { ...dated, ms };
}

export async function runPreVisitAlerts(input: {
  env: NodeJS.ProcessEnv | { TELEGRAM_BOT_TOKEN?: string; TELEGRAM_ALERT_CHAT_ID?: string; PLATFORM_TEST_ONLY_JOBS?: string };
  now?: Date;
  origin?: string;
  query: Query;
  send: (method: string, body: Record<string, unknown>) => Promise<boolean>;
}): Promise<{ sent: number; reason: string }> {
  const env = input.env as { TELEGRAM_BOT_TOKEN?: string; TELEGRAM_ALERT_CHAT_ID?: string };
  const token = env.TELEGRAM_BOT_TOKEN?.trim() ?? "";
  const chatId = env.TELEGRAM_ALERT_CHAT_ID?.trim() ?? "";
  if (!token || !chatId) return { sent: 0, reason: "unconfigured" };
  const now = input.now ?? new Date();
  const seededAt = await readVisitSeed(input.query, input.env);
  const rows = await input.query<AlertRow>(visitAlertSql);
  let sent = 0;
  for (const row of rows) {
    const business: Business | "" = row.business === "emporo" ? "emporo" : row.business === "emoro" ? "emoro" : "";
    const start = startOf(row);
    if (!business || !start || !preVisitDue(start.ms, now.getTime())) continue;
    const stamp = `${start.date}T${start.time}`;
    if ((row.alerted_start ?? "") === stamp) continue;
    const tenants = parseTenants(row.tenants ?? "");
    const phones = tenants.map((tenant) => tenant.phone).filter(Boolean);
    if (visitBacklog(start.ms, phones, seededAt)) continue;
    if (!patTelegramAllowed(phones, input.env)) {
      logSkippedNotTest();
      continue;
    }
    const tidy = alertTidyEnabled(input.env);
    const visit = { date: start.date, time: start.time, address: row.address ?? "", tenants, status: row.status ?? "", business };
    const depart = preVisitKeyboard({ jobId: row.job_id, business, origin: input.origin });
    const delivered = await input.send("sendMessage", {
      chat_id: chatId,
      text: tidy ? preVisitTidyText(visit) : preVisitText(visit),
      parse_mode: "HTML",
      reply_markup: tidy
        ? { inline_keyboard: [[...depart.inline_keyboard[0], ...[mapsButton(visit.address), smsButton({ jobId: row.job_id, business, origin: input.origin })].filter((b) => b !== null)]] }
        : depart,
      ...(tidy ? { link_preview_options: { is_disabled: true } } : { disable_web_page_preview: true }),
    });
    if (!delivered) continue;
    await input.query(
      `INSERT INTO platform.visit_alerts (visit_key, job_id, alerted_start) VALUES ($1, $2, $3)
       ON CONFLICT (visit_key) DO UPDATE SET alerted_start = EXCLUDED.alerted_start, job_id = EXCLUDED.job_id, alerted_at = now()`,
      [row.visit_key, row.job_id, stamp],
    );
    sent += 1;
  }
  return { sent, reason: "done" };
}

async function readVisitSeed(query: Query, env: object): Promise<Date | null> {
  if (!patAlertsRealJobs(env)) return null;
  const rows = await query<{ seeded_at: string | Date | null }>(`SELECT seeded_at FROM platform.pat_alert_seed WHERE id = $1`, [patAlertSeedId]);
  const value = rows[0]?.seeded_at;
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

export function sendPreVisit(token: string, method: string, body: unknown, fetchImpl: typeof fetch): Promise<boolean> {
  return postTelegram(token, method, body, fetchImpl);
}
