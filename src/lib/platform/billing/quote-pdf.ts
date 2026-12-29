import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import { quoteMoneyFields } from "@/lib/platform/billing/money";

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

/** Drive files.export. A drive.file token cannot read a document Make created. */
export function quotePdfUrl(docId: string): string {
  const id = docId.trim();
  const params = new URLSearchParams({ mimeType: "application/pdf", supportsAllDrives: "true" });
  return `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}/export?${params}`;
}

export function quoteDocumentUrl(docId: string): string {
  return `https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId.trim())}`;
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

async function exportFromDrive(fetchImpl: typeof fetch, url: string, token: string): Promise<Attempt> {
  const first = await attempt(fetchImpl, url, { authorization: `Bearer ${token}`, accept: "application/pdf" }, "manual");
  if (first.pdf) return first;
  if (first.status >= 300 && first.status < 400 && first.location) {
    const next = new URL(first.location, url).toString();
    const followed = await attempt(fetchImpl, next, followHeaders(url, first.location, token), "follow");
    if (!followed.pdf) logExport("drive", followed);
    return followed;
  }
  logExport("drive", first);
  return first;
}

type DocElement = {
  paragraph?: { elements?: { textRun?: { content?: unknown } }[]; paragraphStyle?: { namedStyleType?: unknown } };
  table?: { tableRows?: { tableCells?: { content?: unknown[] }[] }[] };
};

function runText(paragraph: DocElement["paragraph"]): string {
  return (paragraph?.elements ?? [])
    .map((element) => (typeof element.textRun?.content === "string" ? element.textRun.content : ""))
    .join("")
    .replace(/\n+$/g, "")
    .trim();
}

function walkDocElements(elements: unknown[] | undefined, lines: string[]): void {
  if (!Array.isArray(elements)) return;
  for (const element of elements) {
    if (!element || typeof element !== "object") continue;
    const row = element as DocElement;
    const text = runText(row.paragraph);
    if (text) lines.push(text);
    for (const tableRow of row.table?.tableRows ?? []) {
      for (const cell of tableRow.tableCells ?? []) walkDocElements(cell.content, lines);
    }
    if (lines.length >= 500) return;
  }
}

/** Paragraphs in document order, including table cells. Drive files are not read. */
export function quoteDocumentLines(doc: unknown): string[] {
  const body = doc && typeof doc === "object" ? (doc as { body?: { content?: unknown[] } }).body : undefined;
  const lines: string[] = [];
  walkDocElements(body?.content, lines);
  return lines;
}

function winAnsi(value: string): string {
  return value.replace(/[^\n\r\t\x20-\x7e\u00a0-\u00ff]/g, "").replace(/\s+/g, " ").trim();
}

function wrapLine(text: string, font: PDFFont, size: number, width: number): string[] {
  const words = text.split(" ").filter(Boolean);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(next, size) <= width) {
      current = next;
      continue;
    }
    if (current) lines.push(current);
    current = word;
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : [""];
}

/** A PDF of the quote text. Nothing is written back to Drive. */
export async function renderQuotePdf(lines: readonly string[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const size = 11;
  const margin = 48;
  const width = 595.28 - margin * 2;
  let page = doc.addPage([595.28, 841.89]);
  let y = 800;
  const draw = (text: string) => {
    if (y < margin + 16) {
      page = doc.addPage([595.28, 841.89]);
      y = 800;
    }
    page.drawText(text, { x: margin, y, size, font, color: rgb(0.06, 0.09, 0.16) });
    y -= 16;
  };
  const visible = lines.map(winAnsi).filter(Boolean);
  for (const line of (visible.length > 0 ? visible : ["Quote"]).slice(0, 500)) {
    for (const row of wrapLine(line, font, size, width)) draw(row.slice(0, 400));
  }
  return doc.save();
}

/**
 * Read-only PDF. Drive export is used when it returns a PDF.
 * A 403 on Make's file falls back to the Docs document, which the documents scope can read,
 * and the PDF is rendered here. Make's file, folder, and template are not changed.
 */
function hasMoneyFigure(text: string): boolean {
  return /\$\s*\d/.test(text);
}

/** Problems when a TEST quote PDF still has a placeholder or is missing the incl-GST total. */
export function quotePdfTextReady(text: string, amountEx: string): string[] {
  const problems: string[] = [];
  if (text.includes("{{")) problems.push("A placeholder is still in the quote.");
  const lines = text.split("\n");
  const inclAt = lines.findIndex((line) => /estimated total \(incl\. gst\)/i.test(line));
  const inclWindow = inclAt >= 0 ? `${lines[inclAt] ?? ""} ${lines[inclAt + 1] ?? ""}` : "";
  const inclBody = inclWindow.replace(/estimated total \(incl\. gst\):?/i, "");
  const footer = lines.find((line) => /^total:/i.test(line.trim()));
  const inclBare = inclAt >= 0 && !hasMoneyFigure(inclBody);
  const footerBare = Boolean(footer && !hasMoneyFigure(footer));
  const money = quoteMoneyFields(amountEx);
  if (inclBare || footerBare) problems.push("The GST-inclusive total is missing.");
  else if (money && inclAt >= 0 && !inclWindow.includes(money.inc)) problems.push("The GST-inclusive total is missing.");
  else if (money && inclAt < 0 && !text.includes(money.inc)) problems.push("The GST-inclusive total is missing.");
  if (money && footer && !footerBare && !footer.includes(money.inc)) problems.push("The GST-inclusive total is missing.");
  if (money && !text.includes(money.ex)) problems.push("The ex-GST total is missing.");
  else if (!money && inclAt < 0 && !footer) problems.push("The total is missing.");
  return [...new Set(problems)];
}

/** Reads the quote document text and title. It does not export or render a PDF. */
export async function readQuoteDocText(docId: string, fetchImpl: typeof fetch, token: string): Promise<{ title: string; text: string; doc: unknown }> {
  const read = await attempt(fetchImpl, quoteDocumentUrl(docId), { authorization: `Bearer ${token}` }, "manual");
  if (!read.bytes.length || read.status !== 200) {
    logExport("docs", read);
    throw new Error("The quote document could not be read.");
  }
  let doc: unknown;
  try {
    doc = JSON.parse(new TextDecoder().decode(read.bytes));
  } catch {
    logExport("docs", read);
    throw new Error("The quote document could not be read.");
  }
  const title = doc && typeof doc === "object" && typeof (doc as { title?: unknown }).title === "string" ? (doc as { title: string }).title : "";
  return { title, text: quoteDocumentLines(doc).join("\n"), doc };
}

export async function exportQuotePdf(docId: string, fetchImpl: typeof fetch, token: string, amountEx = "", optionB = ""): Promise<Uint8Array> {
  const drive = await exportFromDrive(fetchImpl, quotePdfUrl(docId), token);
  if (drive.pdf) return drive.bytes;
  const read = await attempt(fetchImpl, quoteDocumentUrl(docId), { authorization: `Bearer ${token}` }, "manual");
  if (!read.bytes.length || read.status !== 200) {
    logExport("docs", read);
    throw new Error("The quote PDF could not be exported.");
  }
  let doc: unknown;
  try {
    doc = JSON.parse(new TextDecoder().decode(read.bytes));
  } catch {
    logExport("docs", read);
    throw new Error("The quote PDF could not be exported.");
  }
  const lines = quoteDocumentLines(doc);
  const text = lines.join("\n");
  for (const amount of [amountEx, optionB]) {
    const money = quoteMoneyFields(amount);
    if (!money || text.includes(money.inc)) continue;
    lines.push(`Estimated Total (excl. GST) $${money.ex}`);
    lines.push(`ESTIMATED TOTAL (incl. GST) $${money.inc}`);
    lines.push(`Deposit 50% $${money.depositInc}`);
    lines.push(`Final payment 50% $${money.finalInc}`);
  }
  const pdf = await renderQuotePdf(lines);
  console.error("quote pdf render", read.status, lines.length, pdf.byteLength);
  return pdf;
}

/** Reads the quote document and renders it, returning the text the PDF is built from. */
export async function inspectQuotePdf(docId: string, fetchImpl: typeof fetch, token: string): Promise<{ bytes: Uint8Array; text: string }> {
  const read = await attempt(fetchImpl, quoteDocumentUrl(docId), { authorization: `Bearer ${token}` }, "manual");
  if (!read.bytes.length || read.status !== 200) {
    logExport("docs", read);
    throw new Error("The quote PDF could not be exported.");
  }
  let doc: unknown;
  try {
    doc = JSON.parse(new TextDecoder().decode(read.bytes));
  } catch {
    logExport("docs", read);
    throw new Error("The quote PDF could not be exported.");
  }
  const lines = quoteDocumentLines(doc);
  const text = lines.join("\n");
  return { bytes: await renderQuotePdf(lines), text };
}

/** For an authoritative online/PDF pair: use original Drive rendering only.
 * Never substitute the legacy text-only fallback or append computed totals. */
export async function exportOriginalFormalQuotePdf(docId:string,fetchImpl:typeof fetch,token:string):Promise<Uint8Array>{
  if(!/^[A-Za-z0-9_-]{10,150}$/.test(docId))throw new Error("Invalid formal quotation document.");
  const url=quotePdfUrl(docId);
  let drive=await attempt(fetchImpl,url,{authorization:`Bearer ${token}`,accept:"application/pdf"},"manual");
  if(!drive.pdf&&drive.status>=300&&drive.status<400&&drive.location){
    const next=new URL(drive.location,url);
    if(next.protocol!=="https:"||next.username||next.password||!(next.hostname==="www.googleapis.com"||next.hostname==="docs.google.com"||next.hostname==="drive.google.com"||next.hostname.endsWith(".googleusercontent.com")))throw new Error("Unsafe formal export redirect.");
    drive=await attempt(fetchImpl,next.toString(),followHeaders(url,next.toString(),token),"manual");
  }
  if(!drive.pdf||drive.bytes.length>5*1024*1024||drive.bytes.length<100)throw new Error("Original formal PDF unavailable. Use the existing formal-quote workflow.");
  return drive.bytes;
}
