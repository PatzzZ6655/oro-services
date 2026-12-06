export async function quoteDriveToken(fetchImpl: typeof fetch = fetch): Promise<string> {
  const body = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID?.trim() ?? "",
    client_secret: process.env.GOOGLE_CLIENT_SECRET?.trim() ?? "",
    refresh_token: process.env.GOOGLE_DRIVE_REFRESH_TOKEN?.trim() ?? "",
    grant_type: "refresh_token",
  });
  const response = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    console.error("quote pdf token", response.status);
    throw new Error("The quote PDF could not be exported.");
  }
  const json = (await response.json()) as { access_token?: unknown };
  if (typeof json.access_token !== "string" || !json.access_token) throw new Error("The quote PDF could not be exported.");
  return json.access_token;
}

/** Drive files.export. Fails with 403 when the token is drive.file and Make created the doc. */
export function quotePdfUrl(docId: string): string {
  const id = docId.trim();
  const params = new URLSearchParams({ mimeType: "application/pdf", supportsAllDrives: "true" });
  return `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}/export?${params}`;
}

/** Docs export. The documents scope can read a doc Drive will not export. */
export function quoteDocsPdfUrl(docId: string): string {
  return `https://docs.google.com/document/d/${encodeURIComponent(docId.trim())}/export?format=pdf`;
}

type Attempt = {
  status: number;
  contentType: string;
  head: string;
  bytes: Uint8Array;
  location: string;
  pdf: boolean;
};

function byteHead(bytes: Uint8Array): string {
  return [...bytes.slice(0, 16)].map((byte) => byte.toString(16).padStart(2, "0")).join(" ");
}

function isPdf(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
}

function logExport(via: string, attempt: Attempt): void {
  console.error("quote pdf export", via, attempt.status, attempt.contentType || "-", attempt.head || "-");
}

async function attempt(fetchImpl: typeof fetch, url: string, headers: HeadersInit, redirect: RequestRedirect): Promise<Attempt> {
  const response = await fetchImpl(url, { method: "GET", headers, redirect, signal: AbortSignal.timeout(20_000) });
  const bytes = new Uint8Array(await response.arrayBuffer());
  return {
    status: response.status,
    contentType: response.headers.get("content-type") ?? "",
    head: byteHead(bytes),
    bytes,
    location: response.headers.get("location") ?? "",
    pdf: response.ok && isPdf(bytes),
  };
}

/** A download host rejects the bearer token. The same host may still need it. */
function followHeaders(fromUrl: string, location: string, token: string): HeadersInit {
  const next = new URL(location, fromUrl);
  const headers: Record<string, string> = { accept: "application/pdf" };
  if (next.host === new URL(fromUrl).host) headers.authorization = `Bearer ${token}`;
  return headers;
}

async function exportFrom(fetchImpl: typeof fetch, url: string, token: string, via: string): Promise<Attempt> {
  const first = await attempt(fetchImpl, url, { authorization: `Bearer ${token}`, accept: "application/pdf" }, "manual");
  if (first.pdf) return first;
  if (first.status >= 300 && first.status < 400 && first.location) {
    const next = new URL(first.location, url).toString();
    const followed = await attempt(fetchImpl, next, followHeaders(url, first.location, token), "follow");
    if (!followed.pdf) logExport(via, followed);
    return followed;
  }
  logExport(via, first);
  return first;
}

/** Read-only PDF. Drive first, then the Docs export when Drive refuses the file. */
export async function exportQuotePdf(docId: string, fetchImpl: typeof fetch, token: string): Promise<Uint8Array> {
  const drive = await exportFrom(fetchImpl, quotePdfUrl(docId), token, "drive");
  if (drive.pdf) return drive.bytes;
  const docs = await exportFrom(fetchImpl, quoteDocsPdfUrl(docId), token, "docs");
  if (docs.pdf) return docs.bytes;
  throw new Error("The quote PDF could not be exported.");
}
