import {openN2AutomationGuard} from "@/lib/platform/cutover/n2-automation";
import { patchJob } from "@/lib/jobs-app/job-record";
import { aftercareDates } from "@/lib/platform/fields";
import { movePdfParent, readDriveFile } from "@/lib/platform/drive/invoice-move";
import {
  aftercareDraftFolder,
  aftercareFileName,
  aftercareReplacements,
  aftercareTemplateId,
  copyAftercareQuote,
  writeAftercareTokens,
} from "@/lib/platform/drive/aftercare-quote";
import {
  aftercareApprovedFolder,
  aftercareExpireAllowed,
  aftercareExpireProperties,
  aftercareExpiredFolder,
  aftercareQuoteMoveAllowed,
  aftercareQuoteRecentFolder,
  aftercareQuoteSentStatus,
  aftercareTicketDocField,
  aftercareTicketDocProperties,
  aftercareTicketFileName,
  aftercareTicketMovedField,
  aftercareTicketPdfField,
  aftercareTicketPdfProperties,
  aftercareTicketRecentFolder,
  aftercareTicketReplacements,
  aftercareTicketTemplateId,
} from "@/lib/platform/drive/aftercare-actions";

const notionVersion = "2025-09-03";

export type AftercareAction = "quote" | "quoteSend" | "quoteMove" | "ticket" | "ticketSend" | "expire";

type RunResult = { ok: boolean; message: string; http: number };

function headers(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion };
}

function plain(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const parts = (value as { rich_text?: { plain_text?: string }[]; title?: { plain_text?: string }[] }).rich_text
    ?? (value as { title?: { plain_text?: string }[] }).title
    ?? [];
  return parts.map((part) => part.plain_text ?? (part as { text?: { content?: string } }).text?.content ?? "").join("").trim();
}

function dateStart(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const start = (value as { date?: { start?: unknown } }).date?.start;
  return typeof start === "string" ? start.slice(0, 10) : "";
}

function checked(value: unknown): boolean {
  return Boolean(value && typeof value === "object" && (value as { checkbox?: unknown }).checkbox === true);
}

function selected(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const name = (value as { select?: { name?: unknown } }).select?.name;
  return typeof name === "string" ? name : "";
}

async function readPage(pageId: string, token: string, fetchImpl: typeof fetch): Promise<Record<string, unknown> | null> {
  if (!token || !pageId) return null;
  const response = await fetchImpl(`https://api.notion.com/v1/pages/${pageId}`, { headers: headers(token), signal: AbortSignal.timeout(20_000) });
  if (!response.ok) return null;
  const json = (await response.json()) as { properties?: Record<string, unknown> };
  return json.properties ?? null;
}

async function patchPage(pageId: string, token: string, properties: Record<string, unknown>, fetchImpl: typeof fetch): Promise<boolean> {
  const response = await fetchImpl(`https://api.notion.com/v1/pages/${pageId}`, {
    method: "PATCH",
    headers: headers(token),
    body: JSON.stringify({ properties }),
    signal: AbortSignal.timeout(20_000),
  });
  return response.ok;
}

async function uploadPdf(input: { token: string; name: string; folderId: string; bytes: Uint8Array; fetchImpl: typeof fetch }): Promise<{ id: string; url: string } | null> {
  const boundary = "oroaftercare";
  const meta = JSON.stringify({ name: input.name, parents: [input.folderId], mimeType: "application/pdf" });
  const head = new TextEncoder().encode(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/pdf\r\n\r\n`);
  const tail = new TextEncoder().encode(`\r\n--${boundary}--`);
  const body = new Uint8Array(head.length + input.bytes.length + tail.length);
  body.set(head, 0);
  body.set(input.bytes, head.length);
  body.set(tail, head.length + input.bytes.length);
  const response = await input.fetchImpl("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,webViewLink", {
    method: "POST",
    headers: { authorization: `Bearer ${input.token}`, "content-type": `multipart/related; boundary=${boundary}` },
    body,
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) return null;
  const saved = (await response.json()) as { id?: unknown; webViewLink?: unknown };
  if (typeof saved.id !== "string" || !saved.id) return null;
  const url = typeof saved.webViewLink === "string" && saved.webViewLink.startsWith("https://") ? saved.webViewLink : `https://drive.google.com/file/d/${saved.id}/view`;
  return { id: saved.id, url };
}

async function exportPdf(token: string, docId: string, name: string, folderId: string, fetchImpl: typeof fetch): Promise<{ id: string; url: string } | null> {
  const exported = await fetchImpl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(docId)}/export?mimeType=${encodeURIComponent("application/pdf")}`, {
    headers: { authorization: `Bearer ${token}`, accept: "application/pdf" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!exported.ok) return null;
  const bytes = new Uint8Array(await exported.arrayBuffer());
  return uploadPdf({ token, name: name.toLowerCase().endsWith(".pdf") ? name : `${name}.pdf`, folderId, bytes, fetchImpl });
}

async function copyTicket(input: { token: string; name: string; fetchImpl: typeof fetch }): Promise<string> {
  const response = await input.fetchImpl(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(aftercareTicketTemplateId)}/copy?supportsAllDrives=true&fields=id,name`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json" },
      body: JSON.stringify({ name: input.name, parents: [aftercareDraftFolder] }),
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!response.ok) return "";
  const saved = (await response.json()) as { id?: unknown };
  if (typeof saved.id !== "string" || !saved.id || saved.id === aftercareTicketTemplateId) return "";
  return saved.id;
}

export async function runAftercareAction(input: {
  action: AftercareAction;
  jobId: string;
  pageId: string;
  quoteId: string;
  customer: string;
  address: string;
  issueDate: string;
  driveToken: string | null;
  notionToken: string;
  fetchImpl: typeof fetch;
}): Promise<RunResult> {
  try{const guard=await openN2AutomationGuard();if(await guard?.(input.jobId))return {ok:false,message:"This historical job requires a reviewed aftercare action. Nothing was changed.",http:409}}catch{return {ok:false,message:"Job authority is unavailable. Nothing was changed.",http:503}}
  if (!input.driveToken) return { ok: false, message: "Drive is not connected. Nothing was changed.", http: 503 };
  const { ownedAftercarePage, writeOwnedAftercare } = await import("@/lib/platform/drive/aftercare-owned");
  const owned = await ownedAftercarePage(input.jobId, input.pageId);
  const properties = owned ?? await readPage(input.pageId, input.notionToken, input.fetchImpl);
  if (!properties) return { ok: false, message: "The page could not be read. Nothing was changed.", http: 502 };
  const notePage = async (next: Record<string, unknown>) => owned
    ? writeOwnedAftercare(input.jobId, input.pageId, next)
    : patchPage(input.pageId, input.notionToken, next, input.fetchImpl);

  if (input.action === "quote") {
    const copied = await copyAftercareQuote({
      token: input.driveToken,
      name: aftercareFileName(input.quoteId, input.address, input.issueDate),
      fetchImpl: input.fetchImpl,
    }).catch(() => null);
    if (!copied || copied.id === aftercareTemplateId) return { ok: false, message: "The aftercare template was not copied.", http: 502 };
    await writeAftercareTokens({
      token: input.driveToken,
      docId: copied.id,
      replacements: aftercareReplacements({ customer: input.customer, address: input.address, quoteId: input.quoteId, issueDate: input.issueDate }),
      fetchImpl: input.fetchImpl,
    });
    const noted = await notePage({
      "Doc ID (Aftercare)": { rich_text: [{ type: "text", text: { content: copied.id } }] },
    });
    const job = await patchJob(input.jobId, { Status: { select: { name: "Aftercare" } } }).catch(() => false);
    if (!noted || !job) return { ok: false, message: "The copy was made. The page or the job was not updated.", http: 502 };
    return { ok: true, message: "The aftercare quote is in Draft. Nothing was sent.", http: 200 };
  }

  if (input.action === "quoteSend") {
    const docId = plain(properties["Doc ID (Aftercare)"]);
    if (!docId) return { ok: false, message: "This quote has no aftercare document. Nothing was changed.", http: 400 };
    const uploaded = await exportPdf(input.driveToken, docId, `${input.quoteId || "aftercare"}.pdf`, aftercareQuoteRecentFolder, input.fetchImpl);
    if (!uploaded) return { ok: false, message: "The aftercare PDF was not saved. Nothing was changed.", http: 502 };
    const noted = await notePage({
      Status: { select: { name: aftercareQuoteSentStatus } },
      "PDF (Aftercare)": { rich_text: [{ type: "text", text: { content: uploaded.id } }] },
      "URL (Aftercare)": { url: uploaded.url },
    });
    if (!noted) return { ok: false, message: "The PDF is in Recently. The quote was not updated.", http: 502 };
    return { ok: true, message: "The aftercare PDF is in Recently.", http: 200 };
  }

  if (input.action === "quoteMove") {
    if (!aftercareQuoteMoveAllowed(selected(properties.Status), checked(properties["PDF Moved (Aftercare)"]))) {
      return { ok: false, message: "This aftercare quote is not ready to file. Nothing was moved.", http: 400 };
    }
    const pdfId = plain(properties["PDF (Aftercare)"]);
    const file = pdfId ? await readDriveFile(input.driveToken, pdfId, input.fetchImpl) : null;
    if (!file) return { ok: false, message: "The aftercare PDF could not be read. Nothing was moved.", http: 404 };
    const alreadyThere = file.parents.includes(aftercareApprovedFolder);
    const from = file.parents.find((id) => id !== aftercareApprovedFolder) ?? "";
    const moved = alreadyThere
      ? { moved: false, already: true, message: "The PDF is already in that folder." }
      : await movePdfParent({ token: input.driveToken, file, from, to: aftercareApprovedFolder, fetchImpl: input.fetchImpl });
    if (!moved.moved && !moved.already) return { ok: false, message: moved.message, http: 409 };
    const noted = await notePage({ "PDF Moved (Aftercare)": { checkbox: true } });
    if (!noted) return { ok: false, message: "The PDF was filed. The quote was not updated.", http: 502 };
    return { ok: true, message: moved.already ? "PDF already moved." : "PDF moved to Approved.", http: 200 };
  }

  if (input.action === "ticket") {
    const warrantyId = plain(properties["Warranty ID"]) || input.quoteId;
    const address = plain(properties["Property (rollup)"]) || plain(properties["Property (from Job)"]) || input.address;
    const start = dateStart(properties["Start Date"]) || input.issueDate;
    const expiry = aftercareDates(start)?.end ?? "";
    const docId = await copyTicket({ token: input.driveToken, name: aftercareTicketFileName(warrantyId, address, start), fetchImpl: input.fetchImpl });
    if (!docId) return { ok: false, message: "The aftercare ticket was not copied.", http: 502 };
    await writeAftercareTokens({
      token: input.driveToken,
      docId,
      replacements: aftercareTicketReplacements({ address, warrantyId, issueDate: start, expiryDate: expiry }),
      fetchImpl: input.fetchImpl,
    });
    const noted = await notePage(aftercareTicketDocProperties(docId));
    const job = await patchJob(input.jobId, { Status: { select: { name: "Aftercare" } } }).catch(() => false);
    if (!noted || !job) return { ok: false, message: "The ticket was copied. The page or the job was not updated.", http: 502 };
    return { ok: true, message: "The aftercare ticket is in Draft. Nothing was sent.", http: 200 };
  }

  if (input.action === "ticketSend") {
    const docId = plain(properties[aftercareTicketDocField]);
    if (!docId) return { ok: false, message: "This warranty has no aftercare ticket. Nothing was changed.", http: 400 };
    const uploaded = await exportPdf(input.driveToken, docId, "aftercare-ticket.pdf", aftercareTicketRecentFolder, input.fetchImpl);
    if (!uploaded) return { ok: false, message: "The ticket PDF was not saved. Nothing was changed.", http: 502 };
    const noted = await notePage(aftercareTicketPdfProperties(uploaded.id, uploaded.url));
    if (!noted) return { ok: false, message: "The PDF is in Recently. The warranty was not updated.", http: 502 };
    return { ok: true, message: "The ticket PDF is in Recently.", http: 200 };
  }

  if (!aftercareExpireAllowed(selected(properties["Aftercare Status"]), checked(properties[aftercareTicketMovedField]))) {
    return { ok: false, message: "This aftercare ticket is not ready to expire. Nothing was moved.", http: 400 };
  }
  const pdfId = plain(properties[aftercareTicketPdfField]);
  const file = pdfId ? await readDriveFile(input.driveToken, pdfId, input.fetchImpl) : null;
  if (!file) return { ok: false, message: "The ticket PDF could not be read. Nothing was moved.", http: 404 };
  const alreadyThere = file.parents.includes(aftercareExpiredFolder);
  const from = file.parents.find((id) => id !== aftercareExpiredFolder) ?? "";
  const moved = alreadyThere
    ? { moved: false, already: true, message: "The PDF is already in that folder." }
    : await movePdfParent({ token: input.driveToken, file, from, to: aftercareExpiredFolder, fetchImpl: input.fetchImpl });
  if (!moved.moved && !moved.already) return { ok: false, message: moved.message, http: 409 };
  const noted = await notePage(aftercareExpireProperties());
  const job = await patchJob(input.jobId, { Status: { select: { name: "Complete" } } }).catch(() => false);
  if (!noted || !job) return { ok: false, message: "The PDF was filed. The warranty or the job was not updated.", http: 502 };
  return { ok: true, message: moved.already ? "PDF already moved. Aftercare is expired." : "PDF moved to Expired. Aftercare is expired.", http: 200 };
}
