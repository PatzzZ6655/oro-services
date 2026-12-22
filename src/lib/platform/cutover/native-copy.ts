import type { Query } from "@/lib/jobs/queries";

/** Notion page ids and local UUIDs compare equal with or without hyphens. */
export function compactNotionId(value: string | null | undefined): string {
  const hex = String(value ?? "").replace(/-/g, "").toLowerCase();
  const match = /[0-9a-f]{32}/.exec(hex);
  return match?.[0] ?? "";
}

/**
 * Notion page ids that are backups of a native job.
 * Backup stores the page id on platform.job_edits (`notion-page-id`), often dashed,
 * while copy writers store the same page as 32 hex characters.
 */
export async function loadNativeBackupPages(query: Query): Promise<Set<string>> {
  const pages = new Set<string>();
  const natives = await query<{ notion_id: string }>(
    `SELECT notion_id FROM platform.jobs WHERE native_source = 'native'`,
  ).catch(() => []);
  const nativeIds = new Set(natives.map((row) => compactNotionId(row.notion_id)).filter(Boolean));
  if (nativeIds.size === 0) return pages;
  const maps = await query<{ id: string | null; job_id: string | null; before_text: string | null; after_text: string | null }>(
    `SELECT id, job_id, before_text, after_text FROM platform.job_edits WHERE action = 'notion-page-id'`,
  ).catch(() => []);
  for (const row of maps) {
    const local = compactNotionId(row.job_id ?? "") || compactNotionId(String(row.id ?? "").replace(/^notion-page-id:/, ""));
    if (!local || !nativeIds.has(local)) continue;
    for (const value of [row.before_text, row.after_text]) {
      const page = compactNotionId(value ?? "");
      if (page && page !== local) pages.add(page);
    }
  }
  return pages;
}

export async function isNativeBackupPage(query: Query, pageId: string): Promise<boolean> {
  const compact = compactNotionId(pageId);
  if (!compact) return false;
  const pages = await loadNativeBackupPages(query);
  return pages.has(compact);
}

export function isMappedNativeCopy(jobId: string, backupPages: ReadonlySet<string>): boolean {
  const compact = compactNotionId(jobId);
  return Boolean(compact && backupPages.has(compact));
}
