/** Each switch is off unless the env is exactly 1. PLATFORM_AUTOMATION_LIVE and PLATFORM_TEST_ONLY_JOBS are not read. */
export const realSwitches = {
  jobsToday: "PLATFORM_REAL_JOBS_TODAY",
  quoteDecision: "PLATFORM_REAL_QUOTE_DECISION",
  variation: "PLATFORM_REAL_VARIATION",
  quoteWord: "PLATFORM_REAL_QUOTE_WORD",
  depart: "PLATFORM_REAL_DEPART",
  leave: "PLATFORM_REAL_LEAVE",
  intro: "PLATFORM_REAL_INTRO",
  completion: "PLATFORM_REAL_COMPLETION_EMAIL",
  pmReview: "PLATFORM_REAL_PM_REVIEW_EMAIL",
  newJob: "PLATFORM_REAL_NEW_JOB",
  vouchers: "PLATFORM_REAL_VOUCHERS",
  calendar: "PLATFORM_REAL_CALENDAR",
} as const;

export type RealSwitch = keyof typeof realSwitches;

export function realSwitchOn(env: object, name: RealSwitch): boolean {
  return (env as Record<string, string | undefined>)[realSwitches[name]] === "1";
}

/** The native path is already on, and this job is a test job or its real switch is on. */
export function nativePathOpen(input: { enabled: boolean; testJob: boolean; real: boolean }): boolean {
  return input.enabled && (input.testJob || input.real);
}

/** Copy id wins. An empty copy uses the Notion id. Neither means a new copy is allowed. */
export function docIdToUse(copyId: string, notionId: string): string {
  const copy = copyId.trim();
  if (copy) return copy;
  return notionId.trim();
}

export function invoiceDocProperty(type: string): string {
  if (type === "deposit") return "Doc ID (Deposit Invoice)";
  if (type === "stage1") return "Doc ID (Stage 1)";
  if (type === "stage2") return "Doc ID (Stage 2)";
  if (type === "final") return "Doc ID (Final Invoice)";
  return "Doc ID (General)";
}

/** Test jobs stay on the test inbox. A real job uses the real addresses and never CCs anyone here. */
export function realMailTo(input: { testJob: boolean; real: boolean; addresses: readonly string[]; testInbox: string }): string {
  if (input.testJob || !input.real) return input.testInbox;
  const found = input.addresses.map((item) => item.trim()).filter((item) => item.includes("@"));
  return [...new Set(found.map((item) => item.toLowerCase()))].join(", ");
}

/** The first Schedule Created email CCs the PM. A later Schedule Updated email does not. */
export function schedulePmCc(notice: "created" | "updated", pmEmail: string): string {
  const pm = pmEmail.trim();
  if (notice !== "created" || !pm.includes("@")) return "";
  return pm;
}
