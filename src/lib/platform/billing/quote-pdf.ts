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

/** Read-only export of an existing Google Doc. The file is not moved or renamed. */
export function quotePdfUrl(docId: string): string {
  const id = docId.trim();
  const params = new URLSearchParams({ mimeType: "application/pdf", supportsAllDrives: "true" });
  return `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}/export?${params}`;
}

async function exportFailure(response: Response): Promise<never> {
  let reason = "";
  const body = await response.text().catch(() => "");
  try {
    const json = JSON.parse(body) as { error?: { status?: string; message?: string } };
    reason = `${json.error?.status ?? ""} ${json.error?.message ?? ""}`.replace(/\s+/g, " ").trim().slice(0, 180);
  } catch {
    reason = "";
  }
  console.error("quote pdf export", response.status, reason);
  throw new Error("The quote PDF could not be exported.");
}

async function pdfBytes(response: Response): Promise<Uint8Array> {
  if (!response.ok) return exportFailure(response);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length < 4 || bytes[0] !== 0x25 || bytes[1] !== 0x50 || bytes[2] !== 0x44 || bytes[3] !== 0x46) {
    console.error("quote pdf export", response.status, "not a pdf");
    throw new Error("The quote PDF could not be exported.");
  }
  return bytes;
}

/** Drive export often answers 307. The next host rejects the bearer token, so it is left off. */
export async function exportQuotePdf(docId: string, fetchImpl: typeof fetch, token: string): Promise<Uint8Array> {
  const response = await fetchImpl(quotePdfUrl(docId), {
    method: "GET",
    headers: { authorization: `Bearer ${token}`, accept: "application/pdf" },
    redirect: "manual",
    signal: AbortSignal.timeout(20_000),
  });
  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get("location");
    if (!location) throw new Error("The quote PDF could not be exported.");
    const next = new URL(location, response.url || quotePdfUrl(docId)).toString();
    return pdfBytes(await fetchImpl(next, { method: "GET", redirect: "follow", signal: AbortSignal.timeout(20_000) }));
  }
  return pdfBytes(response);
}
