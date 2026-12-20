import { amountFromDocumentText, driveFileId, type DocumentAmount } from "@/lib/jobs-app/doc-amount";
import { driveFullClient } from "@/lib/platform/drive/consent";

/** Read-only Drive access. This is enough to export older quote and invoice files. */
export const driveReadonlyScope = "https://www.googleapis.com/auth/drive.readonly";

type CacheEntry = { modified: string; amount: DocumentAmount; checkedAt: number };
type AmountRow = { amountInc: string; docId: string; pdfUrl: string; amountEx?: string; amountNote?: string };

const amountCache = new Map<string, CacheEntry>();
const freshMs = 2 * 60 * 1000;
const fillBudgetMs = 45_000;

export function clearDocumentAmountCache(): void {
  amountCache.clear();
}

function fileIds(row: AmountRow): string[] {
  return [row.docId.trim(), driveFileId(row.pdfUrl)].filter(Boolean);
}

function applyAmount(row: AmountRow, amount: DocumentAmount): void {
  if (amount.amountInc) row.amountInc = amount.amountInc;
  if (amount.amountEx) row.amountEx = amount.amountEx;
  if (amount.note) row.amountNote = amount.note;
}

async function refreshAccessToken(fetchImpl: typeof fetch, clientId: string, clientSecret: string, refreshToken: string): Promise<string> {
  if (!clientId || !clientSecret || !refreshToken) return "";
  const response = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken, grant_type: "refresh_token" }),
    signal: AbortSignal.timeout(8_000),
  }).catch(() => null);
  if (!response?.ok) return "";
  const json = (await response.json()) as { access_token?: string };
  return json.access_token?.trim() ?? "";
}

async function googleToken(fetchImpl: typeof fetch): Promise<string> {
  const readonlyClient = driveFullClient();
  const readonly = await refreshAccessToken(
    fetchImpl,
    readonlyClient.clientId,
    readonlyClient.clientSecret,
    process.env.GOOGLE_DRIVE_READONLY_REFRESH_TOKEN?.trim() ?? "",
  );
  if (readonly) return readonly;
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

async function docText(fileId: string, token: string, fetchImpl: typeof fetch): Promise<string> {
  const response = await fetchImpl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent("text/plain")}`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(8_000),
  }).catch(() => null);
  if (!response?.ok) return "";
  return response.text();
}

async function pdfText(fileId: string, token: string, fetchImpl: typeof fetch): Promise<string> {
  const response = await fetchImpl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(8_000),
  }).catch(() => null);
  if (!response?.ok) return "";
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length < 5) return "";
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
  return pages.join("\n");
}

async function readDriveAmount(fileId: string, token: string, fetchImpl: typeof fetch, read: () => Promise<string>): Promise<DocumentAmount> {
  const cached = amountCache.get(fileId);
  if (cached && Date.now() - cached.checkedAt < freshMs && (cached.amount.amountInc || cached.amount.amountEx || cached.amount.note)) return cached.amount;
  const modified = await modifiedTime(fileId, token, fetchImpl);
  if (cached && modified && cached.modified === modified && (cached.amount.amountInc || cached.amount.note)) {
    cached.checkedAt = Date.now();
    return cached.amount;
  }
  const amount = amountFromDocumentText(await read());
  if (amount.amountInc || amount.amountEx || amount.note) {
    amountCache.set(fileId, { modified, amount, checkedAt: Date.now() });
  }
  return amount;
}

async function readAmount(docId: string, pdfUrl: string, token: string, fetchImpl: typeof fetch): Promise<DocumentAmount> {
  if (docId) {
    const found = await readDriveAmount(docId, token, fetchImpl, () => docText(docId, token, fetchImpl));
    if (found.amountInc || found.amountEx || found.note) return found;
  }
  const pdfId = driveFileId(pdfUrl);
  if (!pdfId || pdfId === docId) return { amountInc: "", amountEx: "", note: "", source: "" };
  return readDriveAmount(pdfId, token, fetchImpl, () => pdfText(pdfId, token, fetchImpl));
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

/** Applies amounts already cached for these files. Does not download documents. */
export async function applyStoredDocumentAmounts<T extends AmountRow>(rows: T[]): Promise<T[]> {
  const missing = rows.filter((row) => !row.amountInc.trim());
  for (const row of missing) {
    for (const id of fileIds(row)) {
      const memory = amountCache.get(id)?.amount;
      if (memory && (memory.amountInc || memory.amountEx || memory.note)) {
        applyAmount(row, memory);
        break;
      }
    }
  }
  return rows;
}

/** Downloads linked files for rows that are still blank. Failed reads are not cached. */
export async function fillMissingDocumentAmounts<T extends AmountRow>(
  rows: T[],
  fetchImpl: typeof fetch = fetch,
): Promise<T[]> {
  await applyStoredDocumentAmounts(rows);
  const missing = rows.filter((row) => !row.amountInc.trim() && !row.amountNote?.trim() && (row.docId.trim() || row.pdfUrl.trim()));
  if (missing.length === 0) return rows;
  const token = await googleToken(fetchImpl);
  if (!token) return rows;
  const deadline = Date.now() + fillBudgetMs;
  await mapPool(missing, 6, deadline, async (row) => {
    if (Date.now() >= deadline) return;
    const found = await readAmount(row.docId.trim(), row.pdfUrl.trim(), token, fetchImpl).catch(() => ({ amountInc: "", amountEx: "", note: "", source: "" }));
    applyAmount(row, found);
  });
  return rows;
}
