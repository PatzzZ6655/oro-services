import { quoteFileLink } from "@/lib/platform/billing/quote-link";
import { aftercareFileName } from "@/lib/platform/drive/aftercare-quote";
import { aftercareQuoteRecentFolder } from "@/lib/platform/drive/aftercare-actions";
import { flourishFolderId } from "@/lib/platform/drive/flourish-quote";
import { quoteDecisionFolders } from "@/lib/platform/drive/quote-decision";
import { recentQuoteFolder } from "@/lib/platform/drive/quote-pdf";
import { variationFileName, variationPdfName } from "@/lib/platform/drive/quote-variation";
import { quoteWordFolder } from "@/lib/platform/drive/quote-word";
import { isFenceQuoteText } from "@/lib/jobs-app/doc-amount";
import type { Business } from "@/lib/jobs-app/types";

export type SideDoc = { docId: string; docUrl: string; pdfUrl: string };

export function docLink(docId: string): string {
  const id = docId.trim();
  return id ? `https://docs.google.com/document/d/${id}` : "";
}

export function notionUrl(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const url = (value as { url?: unknown }).url;
  return typeof url === "string" ? url.trim() : "";
}

export function notionPlain(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const row = value as { rich_text?: { plain_text?: string }[]; title?: { plain_text?: string }[] };
  return (row.rich_text ?? row.title ?? []).map((part) => part.plain_text ?? "").join("").trim();
}

export function storedPdfUrl(pdfId: string, url: string): string {
  return quoteFileLink(pdfId, url);
}

export function fenceDocName(quoteId: string, address: string, issueDate: string): string {
  return variationFileName({ business: "emoro", kind: "fence", quoteId, address, issueDate });
}

async function driveJson(token: string, url: string, fetchImpl: typeof fetch): Promise<Record<string, unknown> | null> {
  const response = await fetchImpl(url, {
    headers: { authorization: `Bearer ${token}` },
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  if (!response?.ok) return null;
  return await response.json().catch(() => null) as Record<string, unknown> | null;
}

/** Reads one Drive file name. A failed read stays blank. */
export async function driveFileName(token: string, fileId: string, fetchImpl: typeof fetch): Promise<string> {
  if (!token || !fileId.trim()) return "";
  const json = await driveJson(token, `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId.trim())}?fields=name&supportsAllDrives=true`, fetchImpl);
  return typeof json?.name === "string" ? json.name : "";
}

/** Reads a Google Doc as plain text. A failed read stays blank. */
export async function driveDocText(token: string, fileId: string, fetchImpl: typeof fetch): Promise<string> {
  if (!token || !fileId.trim()) return "";
  const response = await fetchImpl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId.trim())}/export?mimeType=${encodeURIComponent("text/plain")}`, {
    headers: { authorization: `Bearer ${token}` },
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  if (!response?.ok) return "";
  return await response.text().catch(() => "");
}

async function fenceQuoteFile(token: string, fileId: string, fetchImpl: typeof fetch): Promise<boolean> {
  const text = await driveDocText(token, fileId, fetchImpl);
  return isFenceQuoteText(text);
}

/** Finds one Drive file by exact name. Nothing is created or moved. */
export async function findDriveFile(token: string, name: string, folderId: string, mime: string, fetchImpl: typeof fetch): Promise<{ id: string; url: string }> {
  const fileName = name.trim();
  if (!token || !fileName || !folderId) return { id: "", url: "" };
  const safe = fileName.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const params = new URLSearchParams({
    q: `name = '${safe}' and '${folderId}' in parents and mimeType = '${mime}' and trashed = false`,
    fields: "files(id,webViewLink)",
    spaces: "drive",
    supportsAllDrives: "true",
    includeItemsFromAllDrives: "true",
    pageSize: "5",
  });
  const json = await driveJson(token, `https://www.googleapis.com/drive/v3/files?${params}`, fetchImpl);
  const files = Array.isArray(json?.files) ? json.files as { id?: unknown; webViewLink?: unknown }[] : [];
  const file = files.find((item) => typeof item.id === "string" && item.id);
  const id = typeof file?.id === "string" ? file.id : "";
  const url = typeof file?.webViewLink === "string" ? file.webViewLink : "";
  return { id, url: id ? quoteFileLink(id, url) : "" };
}

export async function fillMissingPdf(token: string, pdfUrl: string, fileName: string, folderId: string, fetchImpl: typeof fetch): Promise<string> {
  if (pdfUrl.trim()) return pdfUrl.trim();
  const found = await findDriveFile(token, fileName, folderId, "application/pdf", fetchImpl);
  return found.url;
}

export async function fillQuoteSideDocs(input: {
  business: Business;
  quoteId: string;
  address: string;
  issueDate: string;
  docId: string;
  doc1: string;
  doc2: string;
  pdf1Url: string;
  pdf2Url: string;
  aftercareDocId: string;
  aftercarePdfUrl: string;
  fenceDocId: string;
  fencePdfUrl: string;
  token: string;
  fetchImpl: typeof fetch;
}): Promise<{
  docId: string;
  doc1: string;
  doc2: string;
  pdf1Url: string;
  pdf2Url: string;
  aftercareDocId: string;
  aftercarePdfUrl: string;
  fenceDocId: string;
  fencePdfUrl: string;
  fenceFiled: "" | "approve" | "reject";
}> {
  const token = input.token;
  const fetchImpl = input.fetchImpl;
  let docId = input.docId.trim();
  let fenceDocId = input.fenceDocId.trim();
  const fenceName = fenceDocName(input.quoteId, input.address, input.issueDate);
  if (token && docId && !fenceDocId && input.business === "emoro") {
    if (await fenceQuoteFile(token, docId, fetchImpl)) {
      fenceDocId = docId;
      docId = "";
    }
  }
  if (token && !fenceDocId && input.business === "emoro") {
    const found = await findDriveFile(token, fenceName, quoteWordFolder.emoro, "application/vnd.google-apps.document", fetchImpl);
    if (found.id && await fenceQuoteFile(token, found.id, fetchImpl)) fenceDocId = found.id;
  }
  const v1 = variationPdfName(variationFileName({ business: input.business, kind: "variation1", quoteId: input.quoteId, address: input.address, issueDate: input.issueDate }));
  const v2 = variationPdfName(variationFileName({ business: input.business, kind: "variation2", quoteId: input.quoteId, address: input.address, issueDate: input.issueDate }));
  const aftercarePdf = variationPdfName(aftercareFileName(input.quoteId, input.address, input.issueDate));
  const fencePdf = variationPdfName(fenceName);
  let fencePdfUrl = input.fencePdfUrl.trim();
  let fenceFiled: "" | "approve" | "reject" = "";
  if (token && input.business === "emoro") {
    const recent = await findDriveFile(token, fencePdf, recentQuoteFolder.emoro, "application/pdf", fetchImpl);
    const approved = recent.id ? { id: "", url: "" } : await findDriveFile(token, fencePdf, quoteDecisionFolders.emoro.approve, "application/pdf", fetchImpl);
    const rejected = recent.id || approved.id ? { id: "", url: "" } : await findDriveFile(token, fencePdf, quoteDecisionFolders.emoro.reject, "application/pdf", fetchImpl);
    if (recent.url) fencePdfUrl = recent.url;
    else if (approved.url) {
      fencePdfUrl = approved.url;
      fenceFiled = "approve";
    } else if (rejected.url) {
      fencePdfUrl = rejected.url;
      fenceFiled = "reject";
    } else if (!fencePdfUrl) fencePdfUrl = "";
  }
  return {
    docId,
    doc1: input.doc1.trim(),
    doc2: input.doc2.trim(),
    pdf1Url: token ? await fillMissingPdf(token, input.pdf1Url, v1, recentQuoteFolder[input.business], fetchImpl) : input.pdf1Url.trim(),
    pdf2Url: token ? await fillMissingPdf(token, input.pdf2Url, v2, recentQuoteFolder[input.business], fetchImpl) : input.pdf2Url.trim(),
    aftercareDocId: input.aftercareDocId.trim(),
    aftercarePdfUrl: token ? await fillMissingPdf(token, input.aftercarePdfUrl, aftercarePdf, aftercareQuoteRecentFolder, fetchImpl) : input.aftercarePdfUrl.trim(),
    fenceDocId,
    fencePdfUrl,
    fenceFiled,
  };
}

export async function fillFlourishPdf(token: string, quoteNumber: string, pdfUrl: string, fetchImpl: typeof fetch): Promise<string> {
  if (pdfUrl.trim() || !token || !quoteNumber.trim()) return pdfUrl.trim();
  const found = await findDriveFile(token, `${quoteNumber.trim()}.pdf`, flourishFolderId, "application/pdf", fetchImpl);
  return found.url;
}
