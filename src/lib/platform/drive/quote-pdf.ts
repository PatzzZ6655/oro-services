/** Full Drive access for the quote PDF connection. Not the jobs login and not drive.file. */
export const driveFullScope = "https://www.googleapis.com/auth/drive";

/** Make uploads quote PDFs here. These folders are not created or moved. */
export const recentQuoteFolder = {
  emoro: "12zY7D4gfCerHOrEMzmdSSHBbEQz43eHt",
  emporo: "1SXMJRBd6LgzQj3zK0YMvcJ6ivcFD6Aoe",
} as const;

/** Make Ready-to-send uploads invoice PDFs here. These folders are not created or moved. */
export const recentInvoiceFolder = {
  emoro: "1u81jkNfWNyEdeXDkmzA8z_CvuS0yi3bf",
  emporo: "12eQvuftCSzFrxEUovMq7IKoD8PlTJWbM",
} as const;

/** Make files a paid invoice PDF here. These folders are not created or renamed. */
export const receivedInvoiceFolder = {
  emoro: "1QFuTNRsJyiMQxPNyH4NXsIHPbQoUDpzB",
  emporo: "19yBCmv8J3K8dK0NCR2JemLOt3Bz5jCw-",
} as const;

/** TEST jobs only. A missing connection leaves the current Update behaviour. */
export function quotePdfAction(input: { testOnly: boolean; connected: boolean }): "replace" | "test-guard" | "not-connected" {
  if (!input.testOnly) return "test-guard";
  if (!input.connected) return "not-connected";
  return "replace";
}

export function quotePdfFileName(title: string): string {
  const name = title.replace(/[\\/]/g, " ").replace(/\s+/g, " ").trim();
  if (!name) return "";
  return name.toLowerCase().endsWith(".pdf") ? name : `${name}.pdf`;
}

/** Drive query for one exact PDF name in one folder. Other names are left alone. */
export function sameNamePdfQuery(fileName: string, folderId: string): string {
  const safe = fileName.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  return `name = '${safe}' and '${folderId}' in parents and mimeType = 'application/pdf' and trashed = false`;
}

/** Ids whose name matches exactly. A second run, or Make, can trash the file this just uploaded. */
export function sameNamePdfIds(files: readonly { id?: string; name?: string }[], fileName: string): string[] {
  return files.flatMap((file) => (file.id && file.name === fileName ? [file.id] : []));
}

export type QuotePdfReplace = { fileId: string; webViewLink: string; trashed: number; retained: number; fileName: string };

/** Upload the verified new export before touching any existing file. A cleanup failure leaves the old copy recoverable. */
export async function replaceQuotePdf(input: {
  token: string;
  docId: string;
  title: string;
  business: "emoro" | "emporo";
  folderId?: string;
  fetchImpl?: typeof fetch;
}): Promise<QuotePdfReplace> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const fileName = quotePdfFileName(input.title);
  const folderId = input.folderId ?? recentQuoteFolder[input.business];
  if (!fileName) throw new Error("The quote document has no title.");
  const exported = await fetchImpl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(input.docId)}/export?mimeType=${encodeURIComponent("application/pdf")}`, {
    headers: { authorization: `Bearer ${input.token}`, accept: "application/pdf" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!exported.ok) throw new Error("The quote PDF was not exported.");
  const pdf = new Uint8Array(await exported.arrayBuffer());
  if (pdf.length < 4 || pdf[0] !== 0x25 || pdf[1] !== 0x50 || pdf[2] !== 0x44 || pdf[3] !== 0x46) throw new Error("The quote PDF was not exported.");
  const files: { id?: string; name?: string }[] = [];
  let pageToken = "";
  do {
    const params = new URLSearchParams({
      q: sameNamePdfQuery(fileName, folderId),
      fields: "nextPageToken,files(id,name)",
      spaces: "drive",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
      pageSize: "100",
    });
    if (pageToken) params.set("pageToken", pageToken);
    const listed = await fetchImpl(`https://www.googleapis.com/drive/v3/files?${params}`, {
      headers: { authorization: `Bearer ${input.token}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!listed.ok) throw new Error("The Recent folder could not be read.");
    const page = (await listed.json()) as { files?: { id?: string; name?: string }[]; nextPageToken?: unknown };
    files.push(...(page.files ?? []));
    pageToken = typeof page.nextPageToken === "string" ? page.nextPageToken : "";
  } while (pageToken);
  const trashIds = sameNamePdfIds(files, fileName);
  const boundary = "oroquote";
  const meta = JSON.stringify({ name: fileName, parents: [folderId], mimeType: "application/pdf" });
  const headBytes = new TextEncoder().encode(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/pdf\r\n\r\n`);
  const tailBytes = new TextEncoder().encode(`\r\n--${boundary}--`);
  const body = new Uint8Array(headBytes.length + pdf.length + tailBytes.length);
  body.set(headBytes, 0);
  body.set(pdf, headBytes.length);
  body.set(tailBytes, headBytes.length + pdf.length);
  const uploaded = await fetchImpl("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,webViewLink", {
    method: "POST",
    headers: { authorization: `Bearer ${input.token}`, "content-type": `multipart/related; boundary=${boundary}` },
    body,
    signal: AbortSignal.timeout(30_000),
  });
  if (!uploaded.ok) throw new Error("The new PDF was not saved.");
  const saved = (await uploaded.json()) as { id?: unknown; webViewLink?: unknown };
  if (typeof saved.id !== "string" || !saved.id || trashIds.includes(saved.id)) throw new Error("The new PDF was not saved with a distinct file ID.");
  // Never touch an old file until Drive acknowledges a new file ID. A
  // provider error or missing ID above leaves every existing PDF unchanged.
  let trashed = 0;
  let retained = 0;
  for (const id of new Set(trashIds)) {
    const response = await fetchImpl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?supportsAllDrives=true`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json" },
      body: JSON.stringify({ trashed: true }),
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    if (response?.ok) trashed++;
    else retained++;
  }
  return {
    fileId: saved.id,
    webViewLink: typeof saved.webViewLink === "string" ? saved.webViewLink : `https://drive.google.com/file/d/${saved.id}/view`,
    trashed,
    retained,
    fileName,
  };
}
