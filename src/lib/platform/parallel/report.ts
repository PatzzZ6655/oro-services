import { schedulePreview } from "@/lib/platform/schedule/preview";

export function melbourneHour(now = new Date()): number {
  const hour = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Melbourne", hour: "numeric", hourCycle: "h23" }).format(now);
  return Number(hour);
}

/** 07:00 through 19:00 in Melbourne. */
export function importWindow(hour: number): boolean {
  return hour >= 7 && hour <= 19;
}

/** A dry run can be checked at any hour. A real run stays inside the Melbourne window. */
export function syncAllowed(dryRun: boolean, hour: number): boolean {
  return dryRun || importWindow(hour);
}

/**
 * Historical pre-Neon-only schedule description (archive, no longer active).
 * The former Notion-to-copy writer was the Vercel cron at 07:00 UTC, once a day.
 * In December that is 18:00 Melbourne, inside the 07:00–19:00 window. It copies unedited jobs and does not refresh invoices.
 * A 15-minute writer is not enabled. Lists that must be current read Notion at the moment they are opened.
 */
export function copySyncSchedule(): { cron: string; when: string; whatItWrites: string; readThrough: string } {
  return {
    cron: "0 7 * * *",
    when: "Once a day at 07:00 UTC, which is 18:00 Melbourne in December. The import only runs between 07:00 and 19:00 Melbourne.",
    whatItWrites: "Unedited jobs on the platform copy. Invoices are not refreshed, and a job already edited on the platform is left as it is.",
    readThrough: "Jobs today, when its real switch is on, reads Notion as well as the copy. Opening a job already reads that job from Notion. Invoice numbers use Drive, Notion, the copy counter, and the floor.",
  };
}

export function scheduleCopyCheck(): { ok: boolean; missing: string[] } {
  const row = schedulePreview({
    id: "check",
    business: "emoro",
    address: "1 Test Street",
    names: ["Pat"],
    start: "2026-12-02T02:00:00.000Z",
    end: "2026-12-02T03:00:00.000Z",
    calendarEventId: "event",
    emailThreadId: "thread",
  });
  const missing: string[] = [];
  if (!row.booking.includes("at least 24 hours beforehand")) missing.push("booking 24 hours");
  if (!row.update.includes("Sorry for any inconvenience.")) missing.push("update apology");
  if (!row.update.includes("If the new time doesn't suit you")) missing.push("update reply line");
  if (row.update.includes("at least 24 hours beforehand")) missing.push("update still has the booking sentence");
  return { ok: missing.length === 0, missing };
}

export function parallelSummary(input: { imported: number; edited: number; invoiceHeadline: string; scheduleOk: boolean }): string {
  const mail = input.scheduleOk ? "日程邮件文字与 Make 一致。" : "日程邮件文字与 Make 不一致。";
  return `导入了 ${input.imported} 个工单。已在平台改过的 ${input.edited} 个没有被 Notion 盖掉。发票：${input.invoiceHeadline} ${mail}`;
}
