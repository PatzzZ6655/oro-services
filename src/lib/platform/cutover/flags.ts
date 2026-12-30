/** Off unless the env is exactly 1. Notion stays the live source until Pat turns this on. */
export function neonPrimaryOn(env: object = process.env): boolean {
  return (env as { PLATFORM_NEON_PRIMARY?: string }).PLATFORM_NEON_PRIMARY === "1";
}

/** Off unless the env is exactly 1. The backup worker writes Notion only when this is on. */
export function notionBackupOn(env: object = process.env): boolean {
  return (env as { PLATFORM_NOTION_BACKUP?: string }).PLATFORM_NOTION_BACKUP === "1";
}

/** Off unless the env is exactly 1. Neon is the only live source, including jobs created on or before 7 December 2026. */
export function neonOnlyOn(env: object = process.env): boolean {
  return (env as { PLATFORM_NEON_ONLY?: string }).PLATFORM_NEON_ONLY === "1";
}

export const cutoverFlags = {
  primary: "PLATFORM_NEON_PRIMARY",
  backup: "PLATFORM_NOTION_BACKUP",
  neonOnly: "PLATFORM_NEON_ONLY",
} as const;

/** Staged N1 safeguards. Default OFF until the independently reviewed
 * production activation and historical entity transfers are approved. */
export function notionExitGuardOn(env: object = process.env): boolean {
  return (env as { PLATFORM_NOTION_EXIT_GUARD_ENABLED?: string }).PLATFORM_NOTION_EXIT_GUARD_ENABLED === "1";
}
/** A separately scheduled reconcile must not be accidentally admitted in hybrid mode. */
export function independentCalendarOn(env: object = process.env): boolean {
  return (env as { PLATFORM_CALENDAR_RECONCILE_INDEPENDENT?: string }).PLATFORM_CALENDAR_RECONCILE_INDEPENDENT === "1";
}
