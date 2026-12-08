import { parseAddress } from "@/lib/platform/contacts/address";
import { mapStatus } from "@/lib/job-status/map";
import { mapsHref } from "@/lib/jobs-app/address";
import { normalisePropertyAddress } from "@/lib/jobs-app/job-place";
import { siteUrl } from "@/lib/content";

/** Off unless the env is exactly 1. Telegram is not posted while this is off. */
export function departReminderEnabled(env: object = process.env): boolean {
  return (env as { PLATFORM_NATIVE_DEPART_REMINDER?: string }).PLATFORM_NATIVE_DEPART_REMINDER === "1";
}

export type VisitIcon = "repair" | "inspect" | "return" | "outdoor";

const icons: Record<VisitIcon, string> = {
  repair: "🔧",
  inspect: "🔍",
  return: "🔁",
  outdoor: "🏠",
};

/** Repair, a quote or inspect, a return or finish, or outdoor and roof work. */
export function visitIcon(status: string, text: string): VisitIcon {
  const blob = `${status} ${text}`.toLowerCase();
  if (/\broof\b|gutter|outdoor|exterior|outside/.test(blob)) return "outdoor";
  if (/return|finish|complete/.test(blob)) return "return";
  const mapped = mapStatus(status);
  if (mapped?.main === "quoting" || /inspect|quote/.test(blob)) return "inspect";
  return "repair";
}

export function visitIconMark(kind: VisitIcon): string {
  return icons[kind];
}

/** Minutes between two visits from the suburb already stored on the address. No routing API. */
export function travelMinutes(fromAddress: string, toAddress: string): number {
  const from = parseAddress(fromAddress).suburb;
  const to = parseAddress(toAddress).suburb;
  if (from && to && from === to) return 15;
  if (from && to) return 35;
  return 25;
}

export type TravelGap = { afterId: string; beforeId: string; minutes: number };

/** Gaps between timed visits on one day, in start order. All-day cards are skipped. */
export function travelGaps(cards: readonly { id: string; address: string; startMs: number; allDay: boolean; kind?: string }[]): TravelGap[] {
  const timed = cards.filter((card) => !card.allDay && card.kind !== "google").sort((left, right) => left.startMs - right.startMs);
  const gaps: TravelGap[] = [];
  for (let index = 1; index < timed.length; index += 1) {
    const previous = timed[index - 1];
    const next = timed[index];
    if (!previous || !next) continue;
    gaps.push({ afterId: previous.id, beforeId: next.id, minutes: travelMinutes(previous.address, next.address) });
  }
  return gaps;
}

/** Open-Meteo, Melbourne. No key and no paid plan. */
export const melbourneWeatherUrl = "https://api.open-meteo.com/v1/forecast?latitude=-37.81&longitude=144.96&daily=weather_code,temperature_2m_max,temperature_2m_min&timezone=Australia%2FMelbourne&forecast_days=16";

export type DayWeather = { day: string; label: string; high: number; low: number };

export function weatherLabel(code: number): string {
  if (code === 0) return "Clear";
  if (code <= 3) return "Cloud";
  if (code === 45 || code === 48) return "Fog";
  if (code >= 95) return "Storm";
  if (code >= 71 && code <= 77) return "Snow";
  if (code >= 51) return "Rain";
  return "Cloud";
}

export function readWeather(payload: unknown): DayWeather[] {
  if (!payload || typeof payload !== "object") return [];
  const daily = (payload as { daily?: { time?: unknown; weather_code?: unknown; temperature_2m_max?: unknown; temperature_2m_min?: unknown } }).daily;
  const days = Array.isArray(daily?.time) ? daily.time : [];
  const codes = Array.isArray(daily?.weather_code) ? daily.weather_code : [];
  const highs = Array.isArray(daily?.temperature_2m_max) ? daily.temperature_2m_max : [];
  const lows = Array.isArray(daily?.temperature_2m_min) ? daily.temperature_2m_min : [];
  return days.flatMap((day, index) => {
    if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return [];
    const code = Number(codes[index]);
    const high = Number(highs[index]);
    const low = Number(lows[index]);
    if (!Number.isFinite(code) || !Number.isFinite(high) || !Number.isFinite(low)) return [];
    return [{ day, label: weatherLabel(code), high: Math.round(high), low: Math.round(low) }];
  });
}

const openMains = new Set(["new", "contacting", "quoting", "in_progress"]);

/** Active jobs with no booked visit. Closed, invoicing, and draft jobs stay off the tray. */
export function unscheduledJob(status: string, scheduled: string, visitCount: number): boolean {
  if (scheduled.trim() || visitCount > 0 || status.trim() === "Draft") return false;
  const mapped = mapStatus(status);
  return Boolean(mapped && openMains.has(mapped.main));
}

function esc(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Two lines. The address is a link. The message is silent when it is posted. */
export function departReminderText(address: string, time: string): string {
  const place = normalisePropertyAddress(address) || address.trim() || "No address";
  const linked = `<a href="${esc(mapsHref(place))}">${esc(place)}</a>`;
  const when = time.trim() || "All day";
  return [`🚗 <b>Depart</b>`, `${linked} · ${esc(when)}`].join("\n");
}

export function departReminderButton(jobId: string, business: "emoro" | "emporo"): { text: string; url: string } {
  const params = new URLSearchParams({ job: jobId, business, depart: "1" });
  return { text: "Depart", url: `${siteUrl.replace(/\/$/, "")}/internal/sms-reply?${params.toString()}` };
}

/** A visit starting 10 to 20 minutes from now. A 15-minute check cannot miss it or send twice. */
export function departReminderDue(startMs: number, nowMs: number): boolean {
  const lead = startMs - nowMs;
  return lead >= 10 * 60 * 1000 && lead <= 20 * 60 * 1000;
}

/** Extra popup on a new event only. An existing event id is left as it is. */
export function departReminderMinutes(eventId: string, enabled: boolean): string {
  return enabled && !eventId.trim() ? "15" : "";
}
