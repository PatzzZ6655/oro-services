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
  if (!response.ok) throw new Error("The quote PDF could not be exported.");
  const json = (await response.json()) as { access_token?: unknown };
  if (typeof json.access_token !== "string" || !json.access_token) throw new Error("The quote PDF could not be exported.");
  return json.access_token;
}

/** Read-only export of an existing Google Doc. The file is not moved or renamed. */
export function quotePdfUrl(docId: string): string {
  return `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(docId)}/export?mimeType=${encodeURIComponent("application/pdf")}`;
}

export async function exportQuotePdf(docId: string, fetchImpl: typeof fetch, token: string): Promise<Uint8Array> {
  const response = await fetchImpl(quotePdfUrl(docId), {
    method: "GET",
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error("The quote PDF could not be exported.");
  return new Uint8Array(await response.arrayBuffer());
}
