import { normalizePhone } from "@/lib/jobs-app/phones";

/** The only tenant mobile calendar writes and chase reminders may touch while the guard is on. */
export const testJobPhone = "0430016655";

const testJobDial = "+61430016655";

export const skippedNotTest = "skipped_not_test";

/** On unless the env is exactly 0. An unset value stays on. */
export function testOnlyJobs(env: object = process.env): boolean {
  return (env as { PLATFORM_TEST_ONLY_JOBS?: string }).PLATFORM_TEST_ONLY_JOBS !== "0";
}

function phoneParts(phone: string | readonly string[] | null | undefined): string[] {
  const raw = typeof phone === "string" || phone == null ? [phone ?? ""] : [...phone];
  return raw.flatMap((item) => item.split(/[,;\n]/)).map((item) => item.trim()).filter(Boolean);
}

/** True for 0430016655, +61430016655, and 61430016655. Spaces are ignored. */
export function isTestJob(phone: string | readonly string[] | null | undefined): boolean {
  return phoneParts(phone).some((part) => normalizePhone(part) === testJobDial);
}

/** The guard is off, or this job's tenant phone is the test mobile. */
export function passesTestJobGate(phone: string | readonly string[] | null | undefined, env: object = process.env): boolean {
  if (!testOnlyJobs(env)) return true;
  return isTestJob(phone);
}

/** Off unless the env is exactly 1. Telegram reminders to Pat may include real jobs. Customer messages stay on the test gate. */
export function patAlertsRealJobs(env: object = process.env): boolean {
  return (env as { PAT_ALERTS_REAL_JOBS?: string }).PAT_ALERTS_REAL_JOBS === "1";
}

/** Off unless the env is exactly 1. Calendar writes may include real jobs. Customer messages stay on the test gate. */
export function calendarSyncRealJobs(env: object = process.env): boolean {
  return (env as { CALENDAR_SYNC_REAL_JOBS?: string }).CALENDAR_SYNC_REAL_JOBS === "1";
}

/** Off unless the env is exactly 1. Real-job tax invoices only. Does not read PLATFORM_AUTOMATION_LIVE or PLATFORM_TEST_ONLY_JOBS. */
export function invoiceLive(env: object = process.env): boolean {
  return (env as { PLATFORM_INVOICE_LIVE?: string }).PLATFORM_INVOICE_LIVE === "1";
}

/** Off unless the env is exactly 1. Real Stage 1 and Stage 2 reminders only. Deposit, Final, and General stay off. */
export function stageRemindersLive(env: object = process.env): boolean {
  return (env as { PLATFORM_STAGE_REMINDERS?: string }).PLATFORM_STAGE_REMINDERS === "1";
}

/** Off unless the env is exactly 1. Real-job schedule emails only. */
export function nativeScheduleEmail(env: object = process.env): boolean {
  return (env as { PLATFORM_NATIVE_SCHEDULE_EMAIL?: string }).PLATFORM_NATIVE_SCHEDULE_EMAIL === "1";
}

/** A TEST job is always in the tax invoice module. A real job is in it only when PLATFORM_INVOICE_LIVE is 1. */
export function invoiceModuleOpen(testJob: boolean, env: object = process.env): boolean {
  return testJob || invoiceLive(env);
}

/** A Telegram alert to Pat. Real jobs are included only when PAT_ALERTS_REAL_JOBS=1. */
export function patTelegramAllowed(phone: string | readonly string[] | null | undefined, env: object = process.env): boolean {
  if (passesTestJobGate(phone, env)) return true;
  return patAlertsRealJobs(env);
}

export function logSkippedNotTest(): void {
  console.info(skippedNotTest);
}
