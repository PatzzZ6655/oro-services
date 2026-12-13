import type { ContactDryRow } from "@/lib/platform/contacts/dry-run";

/** Off unless the env is exactly 1. CONTACTS_AUTOSAVE_LIVE is not read. */
export function contactsSyncLive(env: Record<string, string | undefined> = process.env): boolean {
  return env.CONTACTS_SYNC_LIVE === "1";
}

/** Only a row the preview marked would-create, with a mobile, is created. */
export function rowsToCreate(rows: readonly ContactDryRow[]): ContactDryRow[] {
  return rows.filter((row) => row.outcome === "would-create" && Boolean(row.phone));
}

/** The preview name is stored as one display name. Phone, email, and business match the row. */
export function googleCreateBody(row: ContactDryRow): Record<string, unknown> {
  const body: Record<string, unknown> = {
    names: [{ unstructuredName: row.displayName }],
    organizations: [{ name: row.business }],
    biographies: [{ value: row.note, contentType: "TEXT_PLAIN" }],
  };
  if (row.phone) body.phoneNumbers = [{ value: row.phone }];
  if (row.email) body.emailAddresses = [{ value: row.email }];
  return body;
}

/** Existing fields only. Status uses the saved option that is already on the contact. */
export function notionContactSavedProperties(resourceName: string): Record<string, unknown> {
  return {
    "Google Contact ID": { rich_text: [{ type: "text", text: { content: resourceName.slice(0, 200) } }] },
    "Google Contact Status": { select: { name: "saved" } },
  };
}

export type SyncRowResult = {
  notionId: string;
  displayName: string;
  result: "created" | "skipped" | "failed";
  detail: string;
};

export async function syncWouldCreateRows(input: {
  rows: readonly ContactDryRow[];
  readNotionId: (notionId: string) => Promise<string>;
  googleHasPhone: (phone: string) => Promise<boolean>;
  create: (row: ContactDryRow) => Promise<string | null>;
  writeNotion: (notionId: string, resourceName: string) => Promise<boolean>;
}): Promise<SyncRowResult[]> {
  const results: SyncRowResult[] = [];
  for (const row of rowsToCreate(input.rows)) {
    const existing = (await input.readNotionId(row.notionId).catch(() => "")).trim();
    if (existing) {
      results.push({ notionId: row.notionId, displayName: row.displayName, result: "skipped", detail: "already saved" });
      continue;
    }
    if (await input.googleHasPhone(row.phone)) {
      results.push({ notionId: row.notionId, displayName: row.displayName, result: "skipped", detail: "phone already in Google" });
      continue;
    }
    const resourceName = await input.create(row).catch(() => null);
    if (!resourceName) {
      results.push({ notionId: row.notionId, displayName: row.displayName, result: "failed", detail: "Google did not create the contact" });
      continue;
    }
    const written = await input.writeNotion(row.notionId, resourceName).catch(() => false);
    results.push(written
      ? { notionId: row.notionId, displayName: row.displayName, result: "created", detail: resourceName }
      : { notionId: row.notionId, displayName: row.displayName, result: "failed", detail: "created, but the id was not saved" });
  }
  return results;
}
