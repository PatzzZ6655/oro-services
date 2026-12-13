import { loadContactsRefreshToken } from "@/lib/platform/contacts/connection";
import { peopleAccessToken, searchContactsRead } from "@/lib/platform/contacts/people-read";
import { loadContactDryRun } from "@/lib/platform/contacts/dry-run-load";
import { auMobile, type ContactDryRow } from "@/lib/platform/contacts/dry-run";
import { contactsSyncLive, googleCreateBody, notionContactSavedProperties, syncWouldCreateRows, type SyncRowResult } from "@/lib/platform/contacts/sync-plan";
import { plain, type NotionPage } from "@/lib/platform/fields";

const notionVersion = "2025-09-03";
const createUrl = "https://people.googleapis.com/v1/people:createContact";

export { contactsSyncLive };

function notionGoogleId(page: NotionPage): string {
  return plain(page.properties?.["Google Contact ID"]);
}

async function readNotionGoogleId(token: string, notionId: string, fetchImpl: typeof fetch): Promise<string> {
  const response = await fetchImpl(`https://api.notion.com/v1/pages/${notionId}`, {
    headers: { authorization: `Bearer ${token}`, "notion-version": notionVersion },
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return "";
  return notionGoogleId((await response.json()) as NotionPage);
}

async function writeNotionSaved(token: string, notionId: string, resourceName: string, fetchImpl: typeof fetch): Promise<boolean> {
  const response = await fetchImpl(`https://api.notion.com/v1/pages/${notionId}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({ properties: notionContactSavedProperties(resourceName) }),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  return response.ok;
}

async function createGoogleContact(access: string, row: ContactDryRow, fetchImpl: typeof fetch): Promise<string | null> {
  const response = await fetchImpl(createUrl, {
    method: "POST",
    headers: { authorization: `Bearer ${access}`, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(googleCreateBody(row)),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return null;
  const json = (await response.json()) as { resourceName?: unknown };
  return typeof json.resourceName === "string" && json.resourceName.startsWith("people/") ? json.resourceName : null;
}

/** Creates only would-create rows. Existing Google contacts are not changed. */
export async function runContactSync(fetchImpl: typeof fetch = fetch): Promise<{ ok: boolean; live: boolean; results: SyncRowResult[]; message: string }> {
  if (!contactsSyncLive()) return { ok: false, live: false, results: [], message: "Saving contacts is switched off. Nothing was written." };
  const notion = process.env.NOTION_TOKEN?.trim() ?? "";
  const refresh = await loadContactsRefreshToken().catch(() => null);
  if (!notion || !refresh) return { ok: false, live: true, results: [], message: "Google Contacts is not connected. Nothing was written." };
  const access = await peopleAccessToken(refresh, fetchImpl);
  const preview = await loadContactDryRun(fetchImpl);
  const results = await syncWouldCreateRows({
    rows: preview.rows,
    readNotionId: (id) => readNotionGoogleId(notion, id, fetchImpl),
    googleHasPhone: async (phone) => {
      const found = await searchContactsRead(refresh, auMobile(phone) || phone, fetchImpl);
      if (!found.readable) throw new Error("The saved token cannot read Google Contacts.");
      const needle = auMobile(phone);
      return found.phones.some((value) => auMobile(value) === needle);
    },
    create: (row) => createGoogleContact(access, row, fetchImpl),
    writeNotion: (id, resourceName) => writeNotionSaved(notion, id, resourceName, fetchImpl),
  });
  return { ok: true, live: true, results, message: results.length === 0 ? "No new contacts to save." : "Finished. Existing contacts were not changed." };
}
