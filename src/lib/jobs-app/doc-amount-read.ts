import { amountFromDocumentText, documentAmountCacheCurrent, documentAmountCacheSource, driveFileId, type DocumentAmount, type DocumentAmountKind } from "@/lib/jobs-app/doc-amount";
import { loadDocumentAmountCache, upsertDocumentAmountCache } from "@/lib/jobs-app/doc-amount-cache";
import { loadFrozenQuoteAmounts, frozenQuoteAmountKey } from "@/lib/jobs-app/quote-amount-store";
import { driveFullAccessToken } from "@/lib/platform/drive/token";

type CacheEntry = { modified: string; amount: DocumentAmount; cacheSource: string; checkedAt: number };
type AmountRow = { amountInc: string; docId: string; pdfUrl: string; amountEx?: string; amountNote?: string; fenceQuote?: boolean; kind?: DocumentAmountKind; id?: string; pageId?: string; jobId?: string; number?: string; business?: string };
type DriveRead = { ok: boolean; text: string };

const amountCache = new Map<string, CacheEntry>();
const freshMs = 2 * 60 * 1000;
const noneMs = 24 * 60 * 60 * 1000;
export const fillBudgetMs = 20_000;
export const fillConcurrency = 10;

const emptyAmount: DocumentAmount = { amountInc: "", amountEx: "", note: "", source: "" };

export function clearDocumentAmountCache(): void {
  amountCache.clear();
}

function rowKind(row: AmountRow): DocumentAmountKind {
  return row.kind === "invoice" ? "invoice" : "quote";
}

function cacheKey(fileId: string, kind: DocumentAmountKind): string {
  return `${kind}:${fileId}`;
}

function fileIds(row: AmountRow): string[] {
  return [row.docId.trim(), driveFileId(row.pdfUrl)].filter(Boolean);
}

function hasAmount(amount: DocumentAmount): boolean {
  return Boolean(amount.amountInc || amount.amountEx || amount.note);
}

function applyAmount(row: AmountRow, amount: DocumentAmount): void {
  if (amount.amountInc) row.amountInc = amount.amountInc;
  if (amount.amountEx) row.amountEx = amount.amountEx;
  if (amount.note) row.amountNote = amount.note;
  if (amount.fenceQuote) row.fenceQuote = true;
}

function remember(fileId: string, kind: DocumentAmountKind, modified: string, amount: DocumentAmount, cacheSource: string): void {
  amountCache.set(cacheKey(fileId, kind), { modified, amount, cacheSource, checkedAt: Date.now() });
}

function cachedEntry(fileId: string, kind: DocumentAmountKind): CacheEntry | undefined {
  return amountCache.get(cacheKey(fileId, kind));
}

function currentCache(entry: CacheEntry | undefined): entry is CacheEntry {
  return Boolean(entry && documentAmountCacheCurrent(entry.cacheSource));
}

function freshNone(entry: CacheEntry | undefined): boolean {
  return Boolean(entry && currentCache(entry) && entry.cacheSource.startsWith("none|") && Date.now() - entry.checkedAt < noneMs);
}

function rowNeedsDriveRead(row: AmountRow): boolean {
  if (row.amountInc.trim() || row.amountNote?.trim()) return false;
  const ids = fileIds(row);
  if (ids.length === 0) return false;
  const kind = rowKind(row);
  return !ids.every((id) => freshNone(cachedEntry(id, kind)));
}

/** Counts rows that still need a Drive read after cache and none-skips. */
export function remainingDocumentAmountReads(rows: AmountRow[]): number {
  return rows.filter(rowNeedsDriveRead).length;
}

async function googleToken(fetchImpl: typeof fetch): Promise<string> {
  const full = await driveFullAccessToken(fetchImpl).catch(() => null);
  if (full) return full;
  const body = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID?.trim() ?? "",
    client_secret: process.env.GOOGLE_CLIENT_SECRET?.trim() ?? "",
    refresh_token: process.env.GOOGLE_DRIVE_REFRESH_TOKEN?.trim() ?? "",
    grant_type: "refresh_token",
  });
  if (!body.get("refresh_token") || !body.get("client_id")) return "";
  const response = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(8_000),
  }).catch(() => null);
  if (!response?.ok) return "";
  const json = (await response.json()) as { access_token?: string };
  return json.access_token?.trim() ?? "";
}

async function modifiedTime(fileId: string, token: string, fetchImpl: typeof fetch): Promise<string> {
  const response = await fetchImpl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=modifiedTime&supportsAllDrives=true`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(4_000),
  }).catch(() => null);
  if (!response?.ok) return "";
  const json = (await response.json()) as { modifiedTime?: string };
  return json.modifiedTime?.trim() ?? "";
}

async function docText(fileId: string, token: string, fetchImpl: typeof fetch): Promise<DriveRead> {
  const response = await fetchImpl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent("text/plain")}`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(8_000),
  }).catch(() => null);
  if (!response?.ok) return { ok: false, text: "" };
  return { ok: true, text: await response.text() };
}

async function pdfText(fileId: string, token: string, fetchImpl: typeof fetch): Promise<DriveRead> {
  const response = await fetchImpl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(8_000),
  }).catch(() => null);
  if (!response?.ok) return { ok: false, text: "" };
  try {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length < 5) return { ok: true, text: "" };
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const task = pdfjs.getDocument({ data: bytes, isEvalSupported: false, useSystemFonts: true });
    const pdf = await task.promise;
    const pages: string[] = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      pages.push(content.items.map((item) => ("str" in item ? item.str : "")).join("\n"));
    }
    await pdf.destroy();
    return { ok: true, text: pages.join("\n") };
  } catch {
    return { ok: false, text: "" };
  }
}

async function persist(fileId: string, kind: DocumentAmountKind, modified: string, amount: DocumentAmount, cacheSource: string): Promise<void> {
  remember(fileId, kind, modified, amount, cacheSource);
  await upsertDocumentAmountCache({
    fileId,
    modifiedTime: modified,
    amountInc: amount.amountInc,
    amountEx: amount.amountEx,
    amountNote: amount.note,
    source: cacheSource,
  });
}

async function readDriveFile(
  fileId: string,
  kind: DocumentAmountKind,
  token: string,
  fetchImpl: typeof fetch,
  cacheSource: "doc" | "pdf",
  read: () => Promise<DriveRead>,
): Promise<{ ok: boolean; amount: DocumentAmount; modified: string }> {
  const cached = cachedEntry(fileId, kind);
  if (cached && currentCache(cached) && Date.now() - cached.checkedAt < freshMs && hasAmount(cached.amount)) {
    return { ok: true, amount: cached.amount, modified: cached.modified };
  }
  if (freshNone(cached) && cached && Date.now() - cached.checkedAt < freshMs) {
    return { ok: true, amount: emptyAmount, modified: cached.modified };
  }
  const [modified, body] = await Promise.all([
    modifiedTime(fileId, token, fetchImpl),
    read(),
  ]);
  if (cached && currentCache(cached) && modified && cached.modified === modified && hasAmount(cached.amount)) {
    cached.checkedAt = Date.now();
    return { ok: true, amount: cached.amount, modified };
  }
  if (cached && freshNone(cached) && modified && cached.modified === modified) {
    cached.checkedAt = Date.now();
    return { ok: true, amount: emptyAmount, modified };
  }
  if (!body.ok) return { ok: false, amount: emptyAmount, modified };
  const amount = amountFromDocumentText(body.text, kind);
  if (hasAmount(amount)) await persist(fileId, kind, modified, amount, documentAmountCacheSource(cacheSource));
  return { ok: true, amount, modified };
}

async function readAmount(docId: string, pdfUrl: string, kind: DocumentAmountKind, token: string, fetchImpl: typeof fetch): Promise<DocumentAmount> {
  let docOk = !docId;
  let docModified = "";
  if (docId) {
    const found = await readDriveFile(docId, kind, token, fetchImpl, "doc", () => docText(docId, token, fetchImpl));
    docOk = found.ok;
    docModified = found.modified;
    if (hasAmount(found.amount)) return found.amount;
  }
  const pdfId = driveFileId(pdfUrl);
  let pdfOk = !pdfId || pdfId === docId;
  let pdfModified = "";
  if (pdfId && pdfId !== docId) {
    const found = await readDriveFile(pdfId, kind, token, fetchImpl, "pdf", () => pdfText(pdfId, token, fetchImpl));
    pdfOk = found.ok;
    pdfModified = found.modified;
    if (hasAmount(found.amount)) return found.amount;
  }
  if (docOk && pdfOk) {
    if (docId) await persist(docId, kind, docModified, emptyAmount, documentAmountCacheSource("none"));
    if (pdfId && pdfId !== docId) await persist(pdfId, kind, pdfModified, emptyAmount, documentAmountCacheSource("none"));
  }
  return emptyAmount;
}

async function mapPool<T>(items: T[], limit: number, deadline: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  async function worker() {
    while (next < items.length && Date.now() < deadline) {
      const index = next;
      next += 1;
      const item = items[index];
      if (item) await work(item);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
}

function applyCacheRow(fileId: string, kind: DocumentAmountKind, row: { modifiedTime: string; amountInc: string; amountEx: string; amountNote: string; source: string; checkedAt: number }): void {
  amountCache.set(cacheKey(fileId, kind), {
    modified: row.modifiedTime,
    amount: { amountInc: row.amountInc, amountEx: row.amountEx, note: row.amountNote, source: row.source },
    cacheSource: row.source,
    checkedAt: row.checkedAt,
  });
}

function applyCurrentCache(row: AmountRow): void {
  const kind = rowKind(row);
  for (const id of fileIds(row)) {
    const memory = cachedEntry(id, kind);
    if (memory && currentCache(memory) && !memory.cacheSource.startsWith("none|") && hasAmount(memory.amount)) {
      applyAmount(row, memory.amount);
      break;
    }
  }
}

/** Applies amounts already cached for these files. Does not download documents. */
async function readCachedDocumentAmounts<T extends AmountRow>(rows: T[]): Promise<T[]> {
  const missing = rows.filter((row) => !row.amountInc.trim());
  const ids = missing.flatMap(fileIds);
  const stored = await loadDocumentAmountCache(ids);
  for (const row of missing) {
    const kind = rowKind(row);
    for (const [fileId, cached] of stored) applyCacheRow(fileId, kind, cached);
  }
  for (const row of missing) applyCurrentCache(row);
  return rows;
}

function applyQuoteAmountHint(row:AmountRow,hint:AmountRow):void{
  const format = (value: string) => new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(Number(value));
  const valid = (value: string | undefined): value is string => Boolean(value?.trim() && Number.isFinite(Number(value)));
  const note = hint.amountNote || (valid(hint.amountInc) ? format(hint.amountInc) + " inc GST" :
    valid(hint.amountEx) ? format(hint.amountEx) + " ex GST" : "");
  if (note) row.amountNote = "Document only (not recorded): " + note;
  if (hint.fenceQuote) row.fenceQuote = true;
}

/** Desk/list cached reads must also keep quote hints separate from official
 * amounts. Invoice display behavior is unchanged. */
export async function applyStoredDocumentAmounts<T extends AmountRow>(rows:T[]):Promise<T[]>{
  const quotes=rows.filter(row=>row.kind==="quote"&&!row.amountInc.trim()&&!row.amountEx?.trim()&&!row.amountNote?.trim());
  const hints=quotes.map(row=>({...row}));
  await readCachedDocumentAmounts([...rows.filter(row=>row.kind!=="quote"),...hints]);
  for(const [i,hint] of hints.entries())applyQuoteAmountHint(quotes[i]!,hint);
  return rows;
}

/** A passive list never changes recorded quote or job totals. A frozen issued
 * quote has priority; a missing recorded amount may display a labelled file
 * hint, never a substitute authoritative amount. */
export async function applyLatestDocumentAmounts<T extends AmountRow>(
  rows: T[],
  fillMissing = false,
  fetchImpl: typeof fetch = fetch,
): Promise<T[]> {
  const frozen = await loadFrozenQuoteAmounts(rows);
  const applyFrozen = (amounts: typeof frozen) => {
    for (const row of rows) {
      const amount = row.kind === "invoice" ? undefined : amounts.get(frozenQuoteAmountKey(row));
      if (amount) {
        row.amountInc = amount.amountInc;
        row.amountEx = amount.amountEx;
        row.amountNote = "";
      }
    }
  };
  applyFrozen(frozen);
  const missing = rows.filter(row => row.kind !== "invoice" &&
    !frozen.has(frozenQuoteAmountKey(row)) && !row.amountInc.trim() &&
    !row.amountEx?.trim() && !row.amountNote?.trim());
  if (!missing.length) return rows;
  // Use detached copies: the parser/cache may supply a figure but the
  // authoritative amount fields must remain untouched.
  const hints = missing.map(row => ({ ...row }));
  if (fillMissing) await fillMissingDocumentAmounts(hints, fetchImpl);
  else await readCachedDocumentAmounts(hints);
  for (const [index, hint] of hints.entries()) applyQuoteAmountHint(missing[index]!,hint);
  // A link may have been published while the missing file was being read.
  applyFrozen(await loadFrozenQuoteAmounts(missing));
  return rows;
}

/** Downloads linked files for rows that are still blank. Failed reads are not cached. */
export async function fillMissingDocumentAmounts<T extends AmountRow>(
  rows: T[],
  fetchImpl: typeof fetch = fetch,
): Promise<T[]> {
  await readCachedDocumentAmounts(rows);
  const missing = rows.filter(rowNeedsDriveRead);
  if (missing.length === 0) return rows;
  const token = await googleToken(fetchImpl);
  if (!token) return rows;
  const deadline = Date.now() + fillBudgetMs;
  await mapPool(missing, fillConcurrency, deadline, async (row) => {
    if (Date.now() >= deadline) return;
    const found = await readAmount(row.docId.trim(), row.pdfUrl.trim(), rowKind(row), token, fetchImpl).catch(() => emptyAmount);
    applyAmount(row, found);
  });
  return rows;
}
