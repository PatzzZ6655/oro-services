import { calendarSyncEnabled } from "@/lib/platform/calendar/write";
import { skippedNotTest, testOnlyJobs } from "@/lib/platform/test-job";

const visitLine = "填了日期、不填时间，就是全天，当天 18:00 再提醒。";

/** The line above the form. It matches whether a Google write can happen. */
export function waitPageLine(env: object = process.env): string {
  if (!calendarSyncEnabled(env)) return `${visitLine}没有写入 Google 日历。`;
  if (testOnlyJobs(env)) return `${visitLine}测试工单会写入 Google 日历，其他工单会跳过。`;
  return `${visitLine}会写入 Google 日历。`;
}

/** The saved note. It says what this save did, not a fixed "nothing was written". */
export function waitSavedMessage(date: string, time: string, write: { action: string; reason: string }): string {
  const noted = time.trim()
    ? `已记下 ${date} ${time}。到那时再提醒。`
    : `已记下 ${date}。当天 18:00 再提醒。`;
  if (write.action === "insert" || write.action === "patch") return `${noted}已写入 Google 日历。`;
  if (write.reason === skippedNotTest) return `${noted}不是测试工单，没有写入 Google。`;
  return time.trim() ? `${noted}日历是影子计划，没有写入 Google。` : `${noted}日历是全天的影子计划，没有写入 Google。`;
}
