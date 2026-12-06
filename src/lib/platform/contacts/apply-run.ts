import { normalizePhone } from "@/lib/jobs-app/phones";
import { assignPendingGroups, isAddressListed, type CleanupPerson, type CleanupWrite } from "@/lib/platform/contacts/cleanup";

export const applyLimitDefault = 12;
export const applyLimitMax = 20;
export const applyGapMs = 400;
export const personFields = "names,organizations,phoneNumbers,emailAddresses,biographies,memberships,metadata";

export type WriteResult = {
  index: number;
  method: string;
  action: string;
  displayName: string;
  ok: boolean;
  status: number;
  message: string;
  attempts: number;
};

export type ApplyBatch = {
  written: number;
  failed: number;
  attempted: number;
  remaining: number;
  nextOffset: number;
  results: WriteResult[];
};

type FetchLike = typeof fetch;

export function shouldRetry(status: number, attempt: number): boolean {
  if (attempt >= 3) return false;
  return status === 429 || status >= 500;
}

export function retryDelayMs(attempt: number): number {
  return Math.min(400 * 2 ** Math.max(0, attempt - 1), 3_200);
}

export function isEtagMismatch(status: number, message: string): boolean {
  return status === 400 && /etag/i.test(message);
}

export function googleErrorMessage(payload: unknown, status: number): string {
  if (payload && typeof payload === "object") {
    const row = payload as { error?: { message?: unknown }; message?: unknown };
    const nested = typeof row.error?.message === "string" ? row.error.message : "";
    const direct = typeof row.message === "string" ? row.message : "";
    const message = (nested || direct).trim();
    if (message) return message.slice(0, 240);
  }
  return `Google returned ${status}.`;
}

export function applySlice(total: number, offsetRaw: unknown, limitRaw: unknown): { start: number; end: number; remaining: number; nextOffset: number } {
  const offset = typeof offsetRaw === "number" && Number.isFinite(offsetRaw) && offsetRaw > 0 ? Math.floor(offsetRaw) : 0;
  const requested = typeof limitRaw === "number" && Number.isFinite(limitRaw) && limitRaw > 0 ? Math.floor(limitRaw) : applyLimitDefault;
  const limit = Math.min(requested, applyLimitMax);
  const start = Math.min(offset, total);
  const end = Math.min(total, start + limit);
  return { start, end, remaining: total - end, nextOffset: end };
}

export function personResourceFromUpdate(url: string): string {
  const match = /\/v1\/(people\/[^:?]+):updateContact/.exec(url);
  return match?.[1] ?? "";
}

export function updateUrlWithoutMemberships(url: string): string {
  const match = /updatePersonFields=([^&]+)/.exec(url);
  if (!match) return url;
  const fields = decodeURIComponent(match[1]).split(",").map((field) => field.trim()).filter((field) => field && field !== "memberships");
  if (fields.length === 0) return "";
  return url.replace(/updatePersonFields=[^&]+/, `updatePersonFields=${fields.join(",")}`);
}

export function etagOf(person: unknown): string {
  if (!person || typeof person !== "object") return "";
  const row = person as { etag?: unknown; metadata?: { sources?: { type?: unknown; etag?: unknown }[] } };
  if (typeof row.etag === "string" && row.etag.trim()) return row.etag.trim();
  const sources = row.metadata?.sources ?? [];
  for (const item of sources) {
    if (item?.type === "CONTACT" && typeof item.etag === "string" && item.etag.trim()) return item.etag.trim();
  }
  return "";
}

export function primaryOrg(person: unknown): { name: string; title: string } {
  if (!person || typeof person !== "object" || !Array.isArray((person as { organizations?: unknown }).organizations)) return { name: "", title: "" };
  const orgs = ((person as { organizations: unknown[] }).organizations).flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as { name?: unknown; title?: unknown; metadata?: { primary?: unknown } };
    return [{ name: typeof row.name === "string" ? row.name.trim() : "", title: typeof row.title === "string" ? row.title.trim() : "", primary: row.metadata?.primary === true }];
  });
  const chosen = orgs.find((item) => item.primary && (item.name || item.title)) ?? orgs.find((item) => item.name || item.title);
  return { name: chosen?.name ?? "", title: chosen?.title ?? "" };
}

export function orgMatches(person: unknown, expected: { name?: string; title?: string }): boolean {
  const got = primaryOrg(person);
  if ((expected.name ?? "") && got.name.toLowerCase() !== expected.name?.trim().toLowerCase()) return false;
  if ((expected.title ?? "") && got.title.toLowerCase() !== expected.title?.trim().toLowerCase()) return false;
  return true;
}

export function membershipIds(person: unknown): string[] {
  if (!person || typeof person !== "object") return [];
  const list = (person as { memberships?: unknown }).memberships;
  if (!Array.isArray(list)) return [];
  return list.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const name = (item as { contactGroupMembership?: { contactGroupResourceName?: unknown } }).contactGroupMembership?.contactGroupResourceName;
    return typeof name === "string" && name.trim() ? [name.trim()] : [];
  });
}

export function wantedGroups(body: Record<string, unknown> | null): string[] {
  if (!body || !Array.isArray(body.memberships)) return [];
  return body.memberships.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const name = (item as { contactGroupMembership?: { contactGroupResourceName?: unknown } }).contactGroupMembership?.contactGroupResourceName;
    return typeof name === "string" && name.startsWith("contactGroups/") && !name.includes("/pending/") ? [name] : [];
  });
}

export function updateBodyWithEtag(body: Record<string, unknown> | null, etag: string, resourceName: string): Record<string, unknown> {
  const next = { ...(body ?? {}) };
  delete next.memberships;
  if (Array.isArray(next.organizations)) {
    next.organizations = next.organizations.map((item) => {
      if (!item || typeof item !== "object") return item;
      const row = item as { metadata?: Record<string, unknown> };
      return { ...row, metadata: { ...row.metadata, primary: true } };
    });
  }
  next.etag = etag;
  next.resourceName = resourceName;
  return next;
}

function expectedOrg(body: Record<string, unknown> | null): { name: string; title: string } | null {
  if (!body || !Array.isArray(body.organizations) || !body.organizations[0] || typeof body.organizations[0] !== "object") return null;
  const row = body.organizations[0] as { name?: unknown; title?: unknown };
  const name = typeof row.name === "string" ? row.name.trim() : "";
  const title = typeof row.title === "string" ? row.title.trim() : "";
  return name || title ? { name, title } : null;
}

export async function runContactWrites(input: {
  writes: readonly CleanupWrite[];
  offset?: unknown;
  limit?: unknown;
  groups?: Record<string, string>;
  gapMs?: number;
  people?: readonly CleanupPerson[];
  token: string;
  fetchImpl: FetchLike;
  sleep?: (ms: number) => Promise<void>;
}): Promise<ApplyBatch> {
  const window = applySlice(input.writes.length, input.offset, input.limit);
  const batch = input.writes.slice(window.start, window.end);
  const gap = input.gapMs ?? applyGapMs;
  const sleep = input.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const results: WriteResult[] = [];
  for (let index = 0; index < batch.length; index += 1) {
    if (index > 0 && gap > 0) await sleep(gap);
    const write = batch[index]!;
    results.push(await runOne(write, window.start + index, input.groups ?? {}, input.people ?? [], input.token, input.fetchImpl, sleep));
  }
  const written = results.filter((row) => row.ok).length;
  return {
    written,
    failed: results.length - written,
    attempted: results.length,
    remaining: window.remaining,
    nextOffset: window.nextOffset,
    results,
  };
}

async function runOne(write: CleanupWrite, index: number, groups: Record<string, string>, people: readonly CleanupPerson[], token: string, fetchImpl: FetchLike, sleep: (ms: number) => Promise<void>): Promise<WriteResult> {
  const base = { index, method: write.method, action: write.action, displayName: write.displayName };
  if (!write.url.startsWith("https://people.googleapis.com/v1/")) {
    return { ...base, ok: false, status: 0, message: "That address is not a Google Contacts request.", attempts: 0 };
  }
  const prepared = assignPendingGroups(write.body, groups);
  if (write.method === "PATCH" && write.url.includes(":updateContact")) {
    const updated = await updateWithEtag(write.url, prepared, token, fetchImpl, sleep);
    if (!updated.ok) return { ...base, ...updated };
    const removed = await deleteMergedExtra(write, people, token, fetchImpl, sleep);
    return { ...base, ok: removed.ok, status: removed.status || updated.status, message: removed.message, attempts: updated.attempts + removed.attempts };
  }
  const sent = await send(write.url, write.method, prepared, token, fetchImpl, sleep);
  return { ...base, ...sent };
}

async function updateWithEtag(url: string, body: Record<string, unknown> | null, token: string, fetchImpl: FetchLike, sleep: (ms: number) => Promise<void>): Promise<Pick<WriteResult, "ok" | "status" | "message" | "attempts">> {
  const resource = personResourceFromUpdate(url);
  if (!resource) return { ok: false, status: 0, message: "The contact to update was not named.", attempts: 0 };
  let loaded = await readPerson(resource, token, fetchImpl, sleep);
  if (!loaded.ok) return { ok: false, status: loaded.status, message: loaded.message, attempts: loaded.attempts };
  const updateUrl = updateUrlWithoutMemberships(url);
  let attempts = loaded.attempts;
  let patch: Attempt = { ok: true, status: 200, message: "", attempts: 0 };
  if (updateUrl) {
    if (!loaded.etag) return { ok: false, status: loaded.status, message: "Google did not return an etag.", attempts: loaded.attempts };
    patch = await send(updateUrl, "PATCH", updateBodyWithEtag(body, loaded.etag, resource), token, fetchImpl, sleep);
    attempts += patch.attempts;
    if (isEtagMismatch(patch.status, patch.message)) {
      const again = await readPerson(resource, token, fetchImpl, sleep);
      attempts += again.attempts;
      if (!again.ok || !again.etag) return { ok: false, status: again.status || patch.status, message: again.message || patch.message, attempts };
      loaded = again;
      patch = await send(updateUrl, "PATCH", updateBodyWithEtag(body, again.etag, resource), token, fetchImpl, sleep);
      attempts += patch.attempts;
    }
    if (!patch.ok) return { ok: false, status: patch.status, message: patch.message, attempts };
    const expected = expectedOrg(body);
    if (expected) {
      const check = await readPerson(resource, token, fetchImpl, sleep);
      attempts += check.attempts;
      if (!check.ok) return { ok: false, status: check.status, message: check.message, attempts };
      if (!orgMatches(check.person, expected)) return { ok: false, status: 200, message: "The organization did not stick.", attempts };
    }
  }
  const already = new Set(membershipIds(loaded.person));
  for (const group of wantedGroups(body)) {
    if (already.has(group)) continue;
    const added = await send(`https://people.googleapis.com/v1/${group}/members:modify`, "POST", { resourceNamesToAdd: [resource] }, token, fetchImpl, sleep);
    attempts += added.attempts;
    if (!added.ok) return { ok: false, status: added.status, message: added.message, attempts };
  }
  return { ok: true, status: patch.status, message: "", attempts };
}

type Attempt = { ok: boolean; status: number; message: string; attempts: number; person?: unknown; etag?: string };

async function readPerson(resource: string, token: string, fetchImpl: FetchLike, sleep: (ms: number) => Promise<void>): Promise<Attempt> {
  const sent = await send(`https://people.googleapis.com/v1/${resource}?personFields=${personFields}&sources=READ_SOURCE_TYPE_CONTACT`, "GET", null, token, fetchImpl, sleep);
  return { ...sent, etag: etagOf(sent.person) };
}

function dialsOf(values: readonly string[]): string[] {
  return [...new Set(values.flatMap((value) => {
    const dial = normalizePhone(value);
    return dial ? [dial] : [];
  }))];
}

function textList(person: unknown, key: "phoneNumbers" | "emailAddresses"): string[] {
  if (!person || typeof person !== "object") return [];
  const list = (person as Record<string, unknown>)[key];
  if (!Array.isArray(list)) return [];
  return list.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const value = (item as { value?: unknown }).value;
    return typeof value === "string" && value.trim() ? [value.trim()] : [];
  });
}

function noteOf(person: unknown): string {
  if (!person || typeof person !== "object" || !Array.isArray((person as { biographies?: unknown }).biographies)) return "";
  const bio = (person as { biographies: { value?: unknown }[] }).biographies[0];
  return typeof bio?.value === "string" ? bio.value.trim() : "";
}

function copyMissingBody(extra: unknown, keeper: unknown, etag: string, resourceName: string): Record<string, unknown> | null {
  const body: Record<string, unknown> = { etag, resourceName };
  const missingPhones = dialsOf(textList(extra, "phoneNumbers")).filter((phone) => !dialsOf(textList(keeper, "phoneNumbers")).includes(phone));
  if (missingPhones.length > 0) body.phoneNumbers = [...new Set([...dialsOf(textList(keeper, "phoneNumbers")), ...missingPhones])].map((value) => ({ value }));
  const missingEmails = textList(extra, "emailAddresses").map((email) => email.toLowerCase()).filter((email) => !textList(keeper, "emailAddresses").map((item) => item.toLowerCase()).includes(email));
  if (missingEmails.length > 0) body.emailAddresses = [...new Set([...textList(keeper, "emailAddresses").map((email) => email.toLowerCase()), ...missingEmails])].map((value) => ({ value }));
  const extraOrg = primaryOrg(extra);
  const keptOrg = primaryOrg(keeper);
  if ((extraOrg.name && keptOrg.name.toLowerCase() !== extraOrg.name.toLowerCase()) || (extraOrg.title && keptOrg.title.toLowerCase() !== extraOrg.title.toLowerCase())) {
    body.organizations = [{ name: extraOrg.name || keptOrg.name, ...((extraOrg.title || keptOrg.title) ? { title: extraOrg.title || keptOrg.title } : {}), metadata: { primary: true } }];
  }
  const extraNote = noteOf(extra);
  const keptNote = noteOf(keeper);
  if (extraNote && !keptNote.toLowerCase().includes(extraNote.toLowerCase())) body.biographies = [{ value: keptNote ? `${keptNote}\n${extraNote}` : extraNote, contentType: "TEXT_PLAIN" }];
  return Object.keys(body).length > 2 ? body : null;
}

export function extraIsCovered(extra: unknown, keeper: unknown): boolean {
  const extraPhones = dialsOf(textList(extra, "phoneNumbers"));
  const keptPhones = new Set(dialsOf(textList(keeper, "phoneNumbers")));
  if (extraPhones.some((phone) => !keptPhones.has(phone))) return false;
  const extraEmails = textList(extra, "emailAddresses").map((email) => email.toLowerCase());
  const keptEmails = new Set(textList(keeper, "emailAddresses").map((email) => email.toLowerCase()));
  if (extraEmails.some((email) => !keptEmails.has(email))) return false;
  const extraOrg = primaryOrg(extra);
  if (extraOrg.name || extraOrg.title) {
    const kept = primaryOrg(keeper);
    if (extraOrg.name && kept.name.toLowerCase() !== extraOrg.name.toLowerCase()) return false;
    if (extraOrg.title && kept.title.toLowerCase() !== extraOrg.title.toLowerCase()) return false;
  }
  const extraNote = noteOf(extra);
  if (extraNote && !noteOf(keeper).toLowerCase().includes(extraNote.toLowerCase())) return false;
  const keptGroups = new Set(membershipIds(keeper));
  if (membershipIds(extra).some((group) => !keptGroups.has(group))) return false;
  return true;
}

async function deleteMergedExtra(write: CleanupWrite, people: readonly CleanupPerson[], token: string, fetchImpl: FetchLike, sleep: (ms: number) => Promise<void>): Promise<Attempt> {
  const extras = write.extraResourceNames ?? [];
  if (write.action !== "merge" || extras.length === 0) return { ok: true, status: 0, message: "", attempts: 0 };
  if (extras.length !== 1 || !write.deleteResourceName) {
    const message = extras.length > 1 ? "Not deleted: more than one duplicate." : "Not deleted: address exclusion list.";
    return { ok: true, status: 200, message, attempts: 0 };
  }
  const keeper = personResourceFromUpdate(write.url);
  const extraName = write.deleteResourceName.replace(/^\/+/, "");
  const kept = await readPerson(keeper, token, fetchImpl, sleep);
  const extra = await readPerson(extraName, token, fetchImpl, sleep);
  let attempts = kept.attempts + extra.attempts;
  if (!kept.ok || !extra.ok) return { ok: false, status: kept.status || extra.status, message: kept.message || extra.message || "The duplicate could not be read. Not deleted.", attempts };
  const extraContact = {
    resourceName: extraName,
    displayName: "",
    givenName: "",
    familyName: "",
    organization: primaryOrg(extra.person).name,
    phones: textList(extra.person, "phoneNumbers"),
    emails: [],
    labels: [],
  };
  const names = extra.person && typeof extra.person === "object" ? (extra.person as { names?: { givenName?: unknown; familyName?: unknown; displayName?: unknown }[] }).names?.[0] : undefined;
  extraContact.givenName = typeof names?.givenName === "string" ? names.givenName : "";
  extraContact.familyName = typeof names?.familyName === "string" ? names.familyName : "";
  extraContact.displayName = typeof names?.displayName === "string" ? names.displayName : "";
  if (isAddressListed(extraContact, people)) return { ok: true, status: 200, message: "Not deleted: address exclusion list.", attempts };
  let keeperPerson = kept.person;
  let keeperEtag = kept.etag ?? "";
  if (!extraIsCovered(extra.person, keeperPerson)) {
    const copied = copyMissingBody(extra.person, keeperPerson, keeperEtag, keeper);
    if (copied) {
      const fields = Object.keys(copied).filter((key) => key !== "etag" && key !== "resourceName");
      const wrote = await send(`https://people.googleapis.com/v1/${keeper}:updateContact?updatePersonFields=${fields.join(",")}`, "PATCH", copied, token, fetchImpl, sleep);
      attempts += wrote.attempts;
      if (!wrote.ok) return { ok: false, status: wrote.status, message: wrote.message, attempts };
    }
    for (const group of membershipIds(extra.person)) {
      if (membershipIds(keeperPerson).includes(group)) continue;
      const added = await send(`https://people.googleapis.com/v1/${group}/members:modify`, "POST", { resourceNamesToAdd: [keeper] }, token, fetchImpl, sleep);
      attempts += added.attempts;
      if (!added.ok) return { ok: false, status: added.status, message: added.message, attempts };
    }
    const reread = await readPerson(keeper, token, fetchImpl, sleep);
    attempts += reread.attempts;
    if (!reread.ok || !extraIsCovered(extra.person, reread.person)) return { ok: false, status: 200, message: "Duplicate data is not on the kept contact. Not deleted.", attempts };
    keeperPerson = reread.person;
    keeperEtag = reread.etag ?? keeperEtag;
  }
  void keeperEtag;
  void keeperPerson;
  const removed = await send(`https://people.googleapis.com/v1/${extraName}:deleteContact`, "DELETE", null, token, fetchImpl, sleep);
  return { ok: removed.ok, status: removed.status, message: removed.ok ? `Deleted ${extraName}.` : removed.message, attempts: attempts + removed.attempts };
}

async function send(url: string, method: string, body: Record<string, unknown> | null, token: string, fetchImpl: FetchLike, sleep: (ms: number) => Promise<void>): Promise<Attempt> {
  let attempt = 0;
  let status = 0;
  let message = "";
  let person: unknown;
  while (attempt < 3) {
    attempt += 1;
    const response = await fetchImpl(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
      redirect: "manual",
    });
    status = response.status;
    const payload = await response.json().catch(() => null);
    person = payload;
    if (response.ok) return { ok: true, status, message: "", attempts: attempt, person };
    message = googleErrorMessage(payload, status);
    if (!shouldRetry(status, attempt)) break;
    await sleep(retryDelayMs(attempt));
  }
  return { ok: false, status, message, attempts: attempt, person };
}
