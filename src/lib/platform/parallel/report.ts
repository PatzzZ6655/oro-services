import { schedulePreview } from "@/lib/platform/schedule/preview";

export function melbourneHour(now = new Date()): number {
  const hour = new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Melbourne", hour: "numeric", hourCycle: "h23" }).format(now);
  return Number(hour);
}

/** 07:00 through 19:00 in Melbourne. */
export function importWindow(hour: number): boolean {
  return hour >= 7 && hour <= 19;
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
  if (!row.update.includes("at least 24 hours beforehand")) missing.push("update 24 hours");
  return { ok: missing.length === 0, missing };
}

export function parallelSummary(input: { imported: number; edited: number; invoiceHeadline: string; scheduleOk: boolean }): string {
  const mail = input.scheduleOk ? "日程邮件文字与 Make 一致。" : "日程邮件文字与 Make 不一致。";
  return `导入了 ${input.imported} 个工单。已在平台改过的 ${input.edited} 个没有被 Notion 盖掉。发票：${input.invoiceHeadline} ${mail}`;
}
