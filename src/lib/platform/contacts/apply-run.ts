import { assignPendingGroups, type CleanupWrite } from "@/lib/platform/contacts/cleanup";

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
  const row = person as { etag?: unknown; metadata?: { sources?: { etag?: unknown }[] } };
  if (typeof row.etag === "string" && row.etag.trim()) return row.etag.trim();
  const sources = row.metadata?.sources ?? [];
  for (const item of sources) {
    if (typeof item?.etag === "string" && item.etag.trim()) return item.etag.trim();
  }
  return "";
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
  next.etag = etag;
  next.resourceName = resourceName;
  return next;
}

export async function runContactWrites(input: {
  writes: readonly CleanupWrite[];
  offset?: unknown;
  limit?: unknown;
  groups?: Record<string, string>;
  gapMs?: number;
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
    results.push(await runOne(write, window.start + index, input.groups ?? {}, input.token, input.fetchImpl, sleep));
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

async function runOne(write: CleanupWrite, index: number, groups: Record<string, string>, token: string, fetchImpl: FetchLike, sleep: (ms: number) => Promise<void>): Promise<WriteResult> {
  const base = { index, method: write.method, action: write.action, displayName: write.displayName };
  if (!write.url.startsWith("https://people.googleapis.com/v1/")) {
    return { ...base, ok: false, status: 0, message: "That address is not a Google Contacts request.", attempts: 0 };
  }
  const prepared = assignPendingGroups(write.body, groups);
  if (write.method === "PATCH" && write.url.includes(":updateContact")) {
    return { ...base, ...(await updateWithEtag(write.url, prepared, token, fetchImpl, sleep)) };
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
  const sent = await send(`https://people.googleapis.com/v1/${resource}?personFields=${personFields}`, "GET", null, token, fetchImpl, sleep);
  return { ...sent, etag: etagOf(sent.person) };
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
