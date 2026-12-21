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
