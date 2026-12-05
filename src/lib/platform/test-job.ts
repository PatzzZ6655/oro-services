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

export function logSkippedNotTest(): void {
  console.info(skippedNotTest);
}
