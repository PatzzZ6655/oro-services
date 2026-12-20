import { loadContactsRefreshToken } from "@/lib/platform/contacts/connection";
import { dryContactsFromPages, googleDirectoryMatch, planContactDryRun, auMobile, type ContactDryRow } from "@/lib/platform/contacts/dry-run";
import { listGoogleContactKeys, peopleAccessToken } from "@/lib/platform/contacts/people-read";
import { contactsSyncLive, googleCreateBody, notionContactSavedProperties, syncOneContact, type GoogleCreateResult, type SyncRowResult } from "@/lib/platform/contacts/sync-plan";
import { notionId, plain, relationIds, type NotionPage } from "@/lib/platform/fields";

const notionVersion = "2025-09-03";
const createUrl = "https://people.googleapis.com/v1/people:createContact";

export { contactsSyncLive };

export type SyncOneResponse = { ok: boolean; live: boolean; result: SyncRowResult | null; message: string };

function linkedJob(page: NotionPage): { business: "emoro" | "emporo"; jobId: string } | null {
  const properties = page.properties ?? {};
  const plumbing = relationIds(properties["Jobs (Plumbing)"])[0] ?? "";
  if (plumbing) return { business: "emporo", jobId: plumbing };
  const job = relationIds(properties.Jobs)[0] ?? "";
  return job ? { business: "emoro", jobId: job } : null;
}

async function readNotionPage(token: string, id: string, fetchImpl: typeof fetch): Promise<NotionPage | null> {
  const response = await fetchImpl(`https://api.notion.com/v1/pages/${id}`, {
    headers: { authorization: `Bearer ${token}`, "notion-version": notionVersion },
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return null;
  return (await response.json()) as NotionPage;
}

async function shortGoogleMessage(response: Response): Promise<string> {
  const json = await response.json().catch(() => null) as { error?: { message?: unknown } } | null;
  const message = typeof json?.error?.message === "string" ? json.error.message : "";
  return message.replace(/\s+/g, " ").trim().slice(0, 80) || "Google did not create the contact";
}

async function createGoogleContact(access: string, row: ContactDryRow, fetchImpl: typeof fetch): Promise<GoogleCreateResult> {
  const response = await fetchImpl(createUrl, {
    method: "POST",
    headers: { authorization: `Bearer ${access}`, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(googleCreateBody(row)),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return { status: response.status, message: await shortGoogleMessage(response) };
  const json = (await response.json()) as { resourceName?: unknown };
  if (typeof json.resourceName === "string" && json.resourceName.startsWith("people/")) return { resourceName: json.resourceName };
  return { status: response.status, message: "Google did not return a contact id" };
}

async function writeNotionSaved(token: string, id: string, resourceName: string, fetchImpl: typeof fetch, jobId = ""): Promise<boolean> {
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  if (jobId && await neonOwnsJobId(jobId)) {
    const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
    const { enqueueNotionBackup } = await import("@/lib/platform/cutover/outbox");
    const opened = await openBillingQuery().catch(() => null);
    if (!opened) return false;
    await enqueueNotionBackup({
      kind: "contact",
      notionId: id,
      payload: { properties: notionContactSavedProperties(resourceName) },
      query: opened.query,
    });
    return true;
  }
  const response = await fetchImpl(`https://api.notion.com/v1/pages/${id}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion },
    body: JSON.stringify({ properties: notionContactSavedProperties(resourceName) }),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  return response.ok;
}

/** Creates one contact. The Google list is read once with one access token. Existing contacts are not changed. */
export async function runContactSyncOne(rawId: string, fetchImpl: typeof fetch = fetch): Promise<SyncOneResponse> {
  if (!contactsSyncLive()) return { ok: false, live: false, result: null, message: "Saving contacts is switched off. Nothing was written." };
  const id = notionId(rawId);
  if (!/^[0-9a-f]{32}$/.test(id)) return { ok: false, live: true, result: null, message: "That contact could not be saved. Nothing was written." };
  const notion = process.env.NOTION_TOKEN?.trim() ?? "";
  const refresh = await loadContactsRefreshToken().catch(() => null);
  if (!notion || !refresh) return { ok: false, live: true, result: null, message: "Google Contacts is not connected. Nothing was written." };
  const page = await readNotionPage(notion, id, fetchImpl);
  const link = page ? linkedJob(page) : null;
  const job = link ? await readNotionPage(notion, link.jobId, fetchImpl) : null;
  const dry = page && link && job ? dryContactsFromPages(link.business, [job], [page])[0] : undefined;
  const name = plain(page?.properties?.Name) || "Contact";
  if (!dry) return { ok: true, live: true, result: { notionId: id, displayName: name, result: "skipped", detail: "no-job" }, message: "Finished. Nothing was created." };
  const [planned] = planContactDryRun([dry], []);
  if (!planned) return { ok: true, live: true, result: { notionId: id, displayName: name, result: "skipped", detail: "no-job" }, message: "Finished. Nothing was created." };
  let duplicate: "" | "phone" | "email" | "both" = "";
  if (!dry.googleContactId.trim() && auMobile(dry.phone)) {
    const access = await peopleAccessToken(refresh, fetchImpl);
    const directory = await listGoogleContactKeys(access, fetchImpl);
    if (!directory.readable) {
      return { ok: true, live: true, result: { notionId: id, displayName: planned.displayName, result: "failed", detail: "Google Contacts could not be read.", status: 403 }, message: "Finished. Nothing was created." };
    }
    duplicate = googleDirectoryMatch(directory.people, dry.phone, dry.email);
    const result = await syncOneContact({
      row: planned,
      notionGoogleId: dry.googleContactId,
      googleDuplicate: duplicate,
      create: () => createGoogleContact(access, planned, fetchImpl),
      writeNotion: (resourceName) => writeNotionSaved(notion, id, resourceName, fetchImpl, link?.jobId ?? ""),
    });
    return { ok: true, live: true, result, message: "Finished. Existing contacts were not changed." };
  }
  const result = await syncOneContact({
    row: planned,
    notionGoogleId: dry.googleContactId,
    googleDuplicate: duplicate,
    create: async () => ({ status: 0, message: "Google did not create the contact" }),
    writeNotion: async () => false,
  });
  return { ok: true, live: true, result, message: "Finished. Nothing was created." };
}
