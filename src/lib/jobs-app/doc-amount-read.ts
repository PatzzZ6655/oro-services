import { amountFromDocumentText, driveFileId, type DocumentAmount } from "@/lib/jobs-app/doc-amount";

async function googleToken(fetchImpl: typeof fetch): Promise<string> {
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
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  if (!response?.ok) return "";
  const json = (await response.json()) as { access_token?: string };
  return json.access_token?.trim() ?? "";
}

async function docText(fileId: string, token: string, fetchImpl: typeof fetch): Promise<string> {
  const response = await fetchImpl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export?mimeType=${encodeURIComponent("text/plain")}`, {
    headers: { authorization: `Bearer ${token}` },
    cache: "no-store",
    signal: AbortSignal.timeout(12_000),
  }).catch(() => null);
  if (!response?.ok) return "";
  return response.text();
}

async function pdfText(fileId: string, token: string, fetchImpl: typeof fetch): Promise<string> {
  const response = await fetchImpl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`, {
    headers: { authorization: `Bearer ${token}` },
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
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

async function readAmount(docId: string, pdfUrl: string, token: string, fetchImpl: typeof fetch): Promise<DocumentAmount> {
  if (docId) {
    const text = await docText(docId, token, fetchImpl);
    const found = amountFromDocumentText(text);
    if (found.amountInc || found.amountEx || found.note) return found;
  }
  const pdfId = driveFileId(pdfUrl);
  if (!pdfId) return { amountInc: "", amountEx: "", note: "" };
  return amountFromDocumentText(await pdfText(pdfId, token, fetchImpl));
}

async function mapPool<T>(items: T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next;
      next += 1;
      const item = items[index];
      if (item) await work(item);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
}

/** Fills a blank list amount from the linked Doc or PDF. Nothing is written back. */
export async function fillMissingDocumentAmounts<T extends { amountInc: string; docId: string; pdfUrl: string; amountEx?: string; amountNote?: string }>(
  rows: T[],
  fetchImpl: typeof fetch = fetch,
): Promise<T[]> {
  const missing = rows.filter((row) => !row.amountInc.trim() && (row.docId.trim() || row.pdfUrl.trim()));
  if (missing.length === 0) return rows;
  const token = await googleToken(fetchImpl);
  if (!token) return rows;
  await mapPool(missing, 6, async (row) => {
    const found = await readAmount(row.docId.trim(), row.pdfUrl.trim(), token, fetchImpl).catch(() => ({ amountInc: "", amountEx: "", note: "" }));
    if (found.amountInc) row.amountInc = found.amountInc;
    if (found.amountEx) row.amountEx = found.amountEx;
    if (found.note) row.amountNote = found.note;
  });
  return rows;
}
