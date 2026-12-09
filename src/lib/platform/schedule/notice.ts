export const bookingDayNotice =
  "If you need to change this time, please let us know at least 24 hours beforehand by replying to this email, and we'll arrange another time.";

export const scheduleUpdatedNotice =
  "If the new time doesn't suit you, just reply to this email and we'll happily find another time that works.";

export const bookingSoonNotice =
  "If anything changes, just give us a call or reply to this email and we'll sort it out.";

const noticeMs = 36 * 60 * 60 * 1000;

export type NoticeVisit = { date: string; time?: string };

/** Wall-clock time in Australia/Melbourne, as a UTC instant. */
export function melbourneWallTime(year: number, month: number, day: number, hour: number, minute: number): number {
  const wanted = Date.UTC(year, month - 1, day, hour, minute, 0);
  let utc = wanted;
  for (let pass = 0; pass < 2; pass += 1) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "Australia/Melbourne",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(utc));
    const pick = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value);
    const seen = Date.UTC(pick("year"), pick("month") - 1, pick("day"), pick("hour") % 24, pick("minute"));
    utc += wanted - seen;
  }
  return utc;
}

/** A dated visit. A missing clock is 8:00am Melbourne. A zoned stamp keeps its own instant. */
export function noticeInstant(visit: NoticeVisit | string): number | null {
  const stamp = typeof visit === "string" ? visit.trim() : "";
  if (stamp && /[zZ]|[+-]\d{2}:?\d{2}$/.test(stamp)) {
    const parsed = Date.parse(stamp);
    return Number.isFinite(parsed) ? parsed : null;
  }
  const date = typeof visit === "string" ? visit.trim() : visit.date.trim();
  const time = typeof visit === "string" ? "" : (visit.time ?? "").trim();
  const naive = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2})?)?$/.exec(date);
  if (!naive) return null;
  const clock = /^(\d{1,2}):(\d{2})$/.exec(time) ?? (naive[4] ? [naive[0], naive[4], naive[5] ?? "00"] : null);
  const hour = clock ? Number(clock[1]) : 8;
  const minute = clock ? Number(clock[2]) : 0;
  if (hour > 23 || minute > 59) return null;
  return melbourneWallTime(Number(naive[1]), Number(naive[2]), Number(naive[3]), hour, minute);
}

/** Short notice when the soonest upcoming visit is under 36 hours away. Exactly 36 hours keeps the existing sentence. */
export function bookingChangeLine(visits: readonly (NoticeVisit | string)[], now = new Date()): string {
  const upcoming = visits
    .map(noticeInstant)
    .filter((instant): instant is number => instant !== null && instant >= now.getTime());
  if (upcoming.length === 0) return bookingDayNotice;
  return Math.min(...upcoming) - now.getTime() < noticeMs ? bookingSoonNotice : bookingDayNotice;
}

/** Schedule Updated uses its own closing. A visit under 36 hours still uses the short sentence. */
export function scheduleUpdateChangeLine(visits: readonly (NoticeVisit | string)[], now = new Date()): string {
  const line = bookingChangeLine(visits, now);
  return line === bookingDayNotice ? scheduleUpdatedNotice : line;
}
