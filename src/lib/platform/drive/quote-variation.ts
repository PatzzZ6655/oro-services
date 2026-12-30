import {assertN2LegacyFinancialJobWrite,assertN2LegacyFinancialChildWrite} from "@/lib/platform/cutover/n2-financial-view";
import type { Business } from "@/lib/jobs-app/types";
import { isJobsTodayTest } from "@/lib/jobs-app/jobs-today";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { productionBranchId } from "@/lib/platform/automations/types";
import { docIdToUse, realSwitchOn } from "@/lib/platform/real-switch";
import { jobPageFacts, quoteDecisionFolders, quoteParentMove, sameNotionPage } from "@/lib/platform/drive/quote-decision";
import { readDriveFile } from "@/lib/platform/drive/invoice-move";
import { recentQuoteFolder } from "@/lib/platform/drive/quote-pdf";
import { quoteWordFolder } from "@/lib/platform/drive/quote-word";
import { rollupText } from "@/lib/platform/fields";
import { fenceApprovedStatus, fenceRejectedStatus, variationRejectedStatus } from "@/lib/platform/drive/quote-variation-mark";

export { variationApprovedStatus, variationRejectedStatus, variationDecisionMark, fenceApprovedStatus, fenceRejectedStatus, fenceDecisionMark } from "@/lib/platform/drive/quote-variation-mark";

/** Off unless the env is exactly 1. Notion buttons keep calling Make. */
export function variationEnabled(env: object = process.env): boolean {
  return (env as { PLATFORM_NATIVE_VARIATION?: string }).PLATFORM_NATIVE_VARIATION === "1";
}

/** Make's variation and fence templates. The files are copied. They are not edited. */
export const variationTemplate = {
  emoro: {
    variation1: "1emz6eZWgCazWRlVztxwgKblCBmnVpHabcFmAjJqi6v0",
    variation2: "1jLshfHhy-wSoy_8C2l7Hb0djuxiL3XxXEfzftmoZCsE",
    fence: "1UuGXBVcQbDiSAhF2Ue-VotPdtKAC2t9Fu42Oarby4Mw",
  },
  emporo: {
    variation1: "1kmg5GDF--Z3_NdD929BizHNZDO1hQZZ5UqOy-QPAIBk",
    variation2: "1tyhepLhSRcAA36OUWUUMl9Ht9eRYWKErnTKWaU0yiQs",
  },
} as const;

const templateIds = new Set<string>([
  variationTemplate.emoro.variation1,
  variationTemplate.emoro.variation2,
  variationTemplate.emoro.fence,
  variationTemplate.emporo.variation1,
  variationTemplate.emporo.variation2,
]);

export type VariationKind = "variation1" | "variation2" | "fence";
export type VariationAction = "copy1" | "copy2" | "fence" | "export1" | "export2" | "move1" | "move2" | "reject1" | "reject2" | "moveFence" | "rejectFence" | "next";

/** V1 when that doc id is empty, otherwise V2. Both filled means there is no next variation. */
export function nextVariationStep(doc1: string, doc2: string): "copy1" | "copy2" | "" {
  if (!doc1.trim()) return "copy1";
  if (!doc2.trim()) return "copy2";
  return "";
}

export function variationKind(action: VariationAction): VariationKind {
  if (action === "copy2" || action === "export2" || action === "move2" || action === "reject2") return "variation2";
  if (action === "fence" || action === "moveFence" || action === "rejectFence") return "fence";
  return "variation1";
}

/** Emoro Variation 1 keeps Make's trailing space. Slashes in the address stay. */
export function variationFileName(input: { business: Business; kind: VariationKind; quoteId: string; address: string; issueDate: string }): string {
  const date = input.issueDate.trim().slice(0, 10);
  const quoteId = input.quoteId.trim();
  const address = input.address.trim();
  if (input.kind === "fence") return `${quoteId}_${address}_${date}_Emoro Building`;
  const brand = input.business === "emoro" ? "Emoro Building" : "Emporo Plumbing";
  const mark = input.kind === "variation1" ? "V1" : "V2";
  const name = `${quoteId}_${mark}_${address}_${date}_${brand}`;
  return input.business === "emoro" && input.kind === "variation1" ? `${name} ` : name;
}

export function variationPdfName(docName: string): string {
  const name = docName.replace(/[\\]/g, " ");
  if (!name.trim()) return "variation.pdf";
  return name.toLowerCase().endsWith(".pdf") ? name : `${name}.pdf`;
}

export function variationTokens(input: {
  kind: VariationKind;
  customer: string;
  address: string;
  quoteId: string;
  issueDate: string;
  validUntil: string;
  amountEx: string;
  gst: string;
  amountInc: string;
}): { oldText: string; newText: string }[] {
  if (input.kind === "fence") {
    return [
      { oldText: "client_name", newText: input.customer },
      { oldText: "client_property_address", newText: input.address },
      { oldText: "quote_number", newText: input.quoteId },
      { oldText: "issue_date", newText: input.issueDate },
      { oldText: "valid_until", newText: input.validUntil },
      { oldText: "total_cost_ex_gst", newText: input.amountEx },
      { oldText: "gst_amount", newText: input.gst },
      { oldText: "total_cost_inc_gst", newText: input.amountInc },
    ];
  }
  return [
    { oldText: "customer_name", newText: input.customer },
    { oldText: "property_address", newText: input.address },
    { oldText: "original_quote_number", newText: input.quoteId },
    { oldText: "variation_date", newText: input.issueDate },
  ];
}

export function variationCopyProperties(kind: VariationKind, docId: string): { quote: Record<string, unknown>; job: Record<string, unknown> | null; status: string } {
  if (kind === "fence") {
    return { quote: { "Google Doc ID": rich(docId) }, job: null, status: "" };
  }
  const field = kind === "variation1" ? "Doc ID (Variation 1)" : "Doc ID (Variation 2)";
  const label = kind === "variation1" ? "Variation 1" : "Variation 2";
  return { quote: { [field]: rich(docId) }, job: { Status: { select: { name: label } } }, status: label };
}

export function variationExportProperties(kind: "variation1" | "variation2", pdfId: string, pdfUrl: string): Record<string, unknown> {
  const which = kind === "variation1" ? "1" : "2";
  return {
    Status: { select: { name: `Pending Approved (variation ${which})` } },
    [`PDF ID (Variation ${which})`]: rich(pdfId),
    [`URL (Variation ${which})`]: { url: pdfUrl },
  };
}

export function variationRejectProperties(kind: "variation1" | "variation2"): { quote: Record<string, unknown>; status: string } {
  const status = variationRejectedStatus(kind);
  return { quote: { Status: { select: { name: status } } }, status };
}

export function variationMoveProperties(kind: "variation1" | "variation2"): { quote: Record<string, unknown>; job: Record<string, unknown>; status: string } {
  const which = kind === "variation1" ? "1" : "2";
  const label = `Variation ${which}`;
  return {
    quote: {
      Status: { select: { name: `Approved (variation ${which})_Webhook` } },
      [`PDF Moved (Variation ${which})`]: { checkbox: true },
    },
    job: { Status: { select: { name: label } } },
    status: `Approved (variation ${which})_Webhook`,
  };
}

export type VariationResult = { ok: boolean; changed: boolean; status: string; message: string; http: number; docId?: string };

const notionVersion = "2025-09-03";

function notionHeaders(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, "content-type": "application/json", "notion-version": notionVersion };
}

async function readNotionPage(pageId: string, token: string, fetchImpl: typeof fetch): Promise<Record<string, unknown> | null> {
  if (!token || !pageId) return null;
  const response = await fetchImpl(`https://api.notion.com/v1/pages/${pageId}`, {
    headers: notionHeaders(token),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return null;
  const json = (await response.json()) as { properties?: Record<string, unknown> };
  return json.properties ?? {};
}

async function patchNotion(pageId: string, properties: Record<string, unknown>, token: string, fetchImpl: typeof fetch, jobId = ""): Promise<boolean> {
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  if (jobId && await neonOwnsJobId(jobId)) {
    const { enqueueNotionBackup } = await import("@/lib/platform/cutover/outbox");
    const opened = await openBillingQuery().catch(() => null);
    if (!opened) return false;
    const status = typeof (properties.Status as { select?: { name?: string } } | undefined)?.select?.name === "string"
      ? (properties.Status as { select: { name: string } }).select.name
      : "";
    if (status) {
      await opened.query(`UPDATE platform.quotes SET status = $2 WHERE notion_id = $1 OR replace(notion_id, '-', '') = replace($1, '-', '')`, [pageId, status]).catch(() => undefined);
      if (pageId.replace(/-/g, "") === jobId.replace(/-/g, "")) {
        const { writeNeonJobPatch } = await import("@/lib/platform/cutover/neon-jobs");
        await writeNeonJobPatch(jobId, properties, opened.query).catch(() => false);
      }
    }
    await enqueueNotionBackup({ kind: "quote", notionId: pageId, payload: { properties }, query: opened.query });
    return true;
  }
  if (!token) return false;
  const response = await fetchImpl(`https://api.notion.com/v1/pages/${pageId}`, {
    method: "PATCH",
    headers: notionHeaders(token),
    body: JSON.stringify({ properties }),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  return response.ok;
}

function rich(value: string): { rich_text: { text: { content: string } }[] } {
  return { rich_text: [{ text: { content: value } }] };
}

function richText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const rich = (value as { rich_text?: { plain_text?: string }[] }).rich_text;
  if (!Array.isArray(rich)) return "";
  return rich.map((part) => part.plain_text ?? "").join("").trim();
}

function titleText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const title = (value as { title?: { plain_text?: string }[] }).title;
  if (!Array.isArray(title)) return "";
  return title.map((part) => part.plain_text ?? "").join("").replace(/\s+/g, " ").trim();
}

function checkbox(value: unknown): boolean {
  return Boolean(value && typeof value === "object" && (value as { checkbox?: unknown }).checkbox === true);
}

function relationId(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const relation = (value as { relation?: { id?: unknown }[] }).relation;
  const id = relation?.[0]?.id;
  return typeof id === "string" ? id : "";
}

function numberText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const row = value as { number?: unknown; formula?: { number?: unknown } };
  const num = typeof row.number === "number" ? row.number : row.formula?.number;
  return typeof num === "number" && Number.isFinite(num) ? String(num) : "";
}

function dateText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const row = value as { date?: { start?: unknown }; formula?: { date?: { start?: unknown } } };
  const start = typeof row.date?.start === "string" ? row.date.start : row.formula?.date?.start;
  return typeof start === "string" ? start.slice(0, 10) : "";
}

function addressKey(business: Business): string {
  return business === "emoro" ? "Property (rollup)" : "Property Address (rollup)";
}

type QuoteFacts = {
  quoteId: string;
  issueDate: string;
  validUntil: string;
  customer: string;
  address: string;
  amountEx: string;
  gst: string;
  amountInc: string;
  jobPageId: string;
  googleDoc: string;
  doc1: string;
  doc2: string;
  pdf1: string;
  pdf2: string;
  moved1: boolean;
  moved2: boolean;
};

function quoteFacts(business: Business, properties: Record<string, unknown>): QuoteFacts {
  return {
    quoteId: titleText(properties["Quote ID"]),
    issueDate: dateText(properties["Issue Date"]),
    validUntil: dateText(properties["Due Date"]),
    customer: rollupText(properties["Customer Name (rollup)"]),
    address: rollupText(properties[addressKey(business)]),
    amountEx: numberText(properties["Quoted Amount"]),
    gst: numberText(properties["Quoted Amount GST"]),
    amountInc: numberText(properties["Quoted Amount (inc GST)"]),
    jobPageId: relationId(properties.Job),
    googleDoc: richText(properties["Google Doc ID"]),
    doc1: richText(properties["Doc ID (Variation 1)"]),
    doc2: richText(properties["Doc ID (Variation 2)"]),
    pdf1: richText(properties["PDF ID (Variation 1)"]),
    pdf2: richText(properties["PDF ID (Variation 2)"]),
    moved1: checkbox(properties["PDF Moved (Variation 1)"]),
    moved2: checkbox(properties["PDF Moved (Variation 2)"]),
  };
}

async function copyTemplate(input: { token: string; templateId: string; name: string; folderId: string; fetchImpl: typeof fetch }): Promise<string> {
  const response = await input.fetchImpl(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(input.templateId)}/copy?supportsAllDrives=true&fields=id,name`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json" },
      body: JSON.stringify({ name: input.name, parents: [input.folderId] }),
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!response.ok) return "";
  const saved = (await response.json()) as { id?: unknown };
  if (typeof saved.id !== "string" || !saved.id || saved.id === input.templateId || templateIds.has(saved.id)) return "";
  return saved.id;
}

async function writeTokens(input: { token: string; docId: string; replacements: readonly { oldText: string; newText: string }[]; fetchImpl: typeof fetch }): Promise<boolean> {
  if (templateIds.has(input.docId)) return false;
  const requests = input.replacements.map((pair) => ({
    replaceAllText: { containsText: { text: pair.oldText, matchCase: true }, replaceText: pair.newText },
  }));
  const response = await input.fetchImpl(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(input.docId)}:batchUpdate`, {
    method: "POST",
    headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json" },
    body: JSON.stringify({ requests }),
    signal: AbortSignal.timeout(20_000),
  });
  return response.ok;
}

async function driveName(token: string, fileId: string, fetchImpl: typeof fetch): Promise<string> {
  const response = await fetchImpl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=name&supportsAllDrives=true`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return "";
  const json = (await response.json()) as { name?: unknown };
  return typeof json.name === "string" ? json.name : "";
}

async function uploadPdf(input: { token: string; name: string; folderId: string; bytes: Uint8Array; fetchImpl: typeof fetch }): Promise<{ id: string; url: string } | null> {
  const boundary = "orovariation";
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

async function loadJob(input: { pageId: string; jobId: string; business: Business; notionToken: string; fetchImpl: typeof fetch; allowRealFile?: boolean }): Promise<{ facts: QuoteFacts } | VariationResult> {
  const quoteProps = await readNotionPage(input.pageId, input.notionToken, input.fetchImpl);
  if (!quoteProps) return { ok: false, changed: false, status: "", message: "The quote could not be read. Nothing was changed.", http: 502 };
  const facts = quoteFacts(input.business, quoteProps);
  if (!sameNotionPage(facts.jobPageId, input.jobId)) {
    return { ok: false, changed: false, status: "", message: "That quote is not on this job. Nothing was changed.", http: 400 };
  }
  const jobProps = await readNotionPage(facts.jobPageId, input.notionToken, input.fetchImpl);
  if (!jobProps) return { ok: false, changed: false, status: "", message: "The job could not be read. Nothing was changed.", http: 502 };
  const job = jobPageFacts(input.business, jobProps);
  if (!isJobsTodayTest(job) && !realSwitchOn(process.env, "variation") && !input.allowRealFile) {
    return { ok: false, changed: false, status: "", message: "Only a TEST job can file a variation here. Nothing was changed.", http: 403 };
  }
  return { facts };
}

/** Stores a Doc ID the copy is missing. The Neon production branch is never written. A missing database is ignored. */
async function rememberDoc(jobId: string, docId: string): Promise<void> {
  if (!jobId.trim() || !docId.trim()) return;
  const opened = await openBillingQuery().catch(() => null);
  if (!opened || opened.branch === productionBranchId || opened.branch.includes(productionBranchId)) return;
  await opened.query(
    `UPDATE platform.billing_docs
     SET sections = jsonb_set(coalesce(sections, '{}'::jsonb), '{docId}', to_jsonb($2::text), true)
     WHERE replace(job_id, '-', '') = replace($1, '-', '') AND coalesce(sections->>'docId', '') = ''`,
    [jobId, docId],
  ).catch(() => undefined);
}

/** Copies a variation or fence doc, exports a variation PDF, or moves that PDF. Nothing is emailed or texted. */
export async function runVariation(input: {
  action: VariationAction;
  business: Business;
  jobId: string;
  pageId: string;
  allowRealFile?: boolean;
  force?: boolean;
  fetchImpl: typeof fetch;
  driveToken: string | null;
  notionToken: string;
}): Promise<VariationResult> {
  try{await assertN2LegacyFinancialJobWrite({jobId:input.jobId,business:input.business});await assertN2LegacyFinancialChildWrite({kind:"quote",pageId:input.pageId,jobId:input.jobId,business:input.business,fetchImpl:input.fetchImpl,token:input.notionToken})}catch{return {ok:false,changed:false,status:"",message:"Historical quote authority requires review. Nothing was copied or moved.",http:409}}
  if (input.action === "next") {
    const loaded = await loadJob(input);
    if ("ok" in loaded) return loaded;
    const step = nextVariationStep(loaded.facts.doc1, loaded.facts.doc2);
    if (!step) return { ok: true, changed: false, status: "", message: "Both variations are already on this quote. Nothing was copied.", http: 200 };
    const copied = await runVariation({ ...input, action: step });
    if (!copied.ok || !copied.changed) return copied;
    const exported = await runVariation({ ...input, action: step === "copy1" ? "export1" : "export2" });
    const which = step === "copy1" ? "1" : "2";
    if (!exported.ok) return { ...exported, changed: true, message: `Variation ${which} is in Draft. ${exported.message}` };
    return { ok: true, changed: true, status: exported.status, message: `Variation ${which} is in Draft and the PDF is in Recently.`, http: 200 };
  }
  const kind = variationKind(input.action);
  if (kind === "fence" && input.business !== "emoro") {
    return { ok: false, changed: false, status: "", message: "Fence is Emoro only. Nothing was copied.", http: 400 };
  }
  const loaded = await loadJob(input);
  if ("ok" in loaded) return loaded;
  const facts = loaded.facts;
  if (!input.driveToken) return { ok: false, changed: false, status: "", message: "Drive is not connected. Nothing was changed.", http: 503 };

  if (input.action === "moveFence" || input.action === "rejectFence") {
    return fileFence({ ...input, facts, rejecting: input.action === "rejectFence" });
  }

  if (input.action === "copy1" || input.action === "copy2" || input.action === "fence") {
    const already = docIdToUse("", kind === "fence" ? facts.googleDoc : kind === "variation1" ? facts.doc1 : facts.doc2);
    if (already && !(input.force === true && kind === "fence")) {
      await rememberDoc(input.jobId, already);
      return { ok: true, changed: false, status: "", message: "The document is already on the quote. A new copy was not made.", http: 200, docId: already };
    }
    const templateId = kind === "fence" ? variationTemplate.emoro.fence : variationTemplate[input.business][kind];
    const name = variationFileName({ business: input.business, kind, quoteId: facts.quoteId, address: facts.address, issueDate: facts.issueDate });
    const copied = await copyTemplate({ token: input.driveToken, templateId, name, folderId: quoteWordFolder[input.business], fetchImpl: input.fetchImpl });
    if (!copied) return { ok: false, changed: false, status: "", message: "The template was not copied. Nothing was changed.", http: 502 };
    const tokens = variationTokens({
      kind,
      customer: facts.customer,
      address: facts.address,
      quoteId: facts.quoteId,
      issueDate: facts.issueDate,
      validUntil: facts.validUntil,
      amountEx: facts.amountEx,
      gst: facts.gst,
      amountInc: facts.amountInc,
    });
    const written = await writeTokens({ token: input.driveToken, docId: copied, replacements: tokens, fetchImpl: input.fetchImpl });
    if (!written) return { ok: false, changed: true, status: "", message: "The copy was made. The wording was not written. The quote was not updated.", http: 502 };
    const saves = variationCopyProperties(kind, copied);
    const quoteSaved = await patchNotion(input.pageId, saves.quote, input.notionToken, input.fetchImpl, input.jobId);
    if (!quoteSaved) return { ok: false, changed: true, status: "", message: "The copy was made. The quote was not updated.", http: 502 };
    if (saves.job) {
      const jobSaved = await patchNotion(facts.jobPageId, saves.job, input.notionToken, input.fetchImpl, input.jobId);
      if (!jobSaved) return { ok: false, changed: true, status: saves.status, message: "The copy was saved. The job status was not.", http: 502 };
    }
    const label = kind === "fence" ? "Fence" : kind === "variation1" ? "Variation 1" : "Variation 2";
    await rememberDoc(input.jobId, copied);
    return { ok: true, changed: true, status: saves.status, message: `${label} is in Draft.`, http: 200 };
  }

  const which = kind === "variation2" ? "variation2" : "variation1";
  if ((input.action === "move1" || input.action === "move2" || input.action === "reject1" || input.action === "reject2") && !(which === "variation1" ? facts.pdf1 : facts.pdf2)) {
    const exported = await runVariation({ ...input, action: which === "variation1" ? "export1" : "export2" });
    if (!exported.ok) return exported;
    const again = await loadJob(input);
    if ("ok" in again) return again;
    if (!(which === "variation1" ? again.facts.pdf1 : again.facts.pdf2)) {
      return { ok: false, changed: true, status: exported.status, message: "The variation PDF is in Recently. It was not filed.", http: 502 };
    }
    return runVariation(input);
  }
  if (input.action === "export1" || input.action === "export2") {
    const docId = which === "variation1" ? facts.doc1 : facts.doc2;
    if (!docId) return { ok: true, changed: false, status: "", message: "This variation has no document. Nothing was changed.", http: 200 };
    const exported = await input.fetchImpl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(docId)}/export?mimeType=${encodeURIComponent("application/pdf")}`, {
      headers: { authorization: `Bearer ${input.driveToken}`, accept: "application/pdf" },
      signal: AbortSignal.timeout(30_000),
    });
    if (!exported.ok) return { ok: false, changed: false, status: "", message: "The variation PDF was not exported. Nothing was changed.", http: 502 };
    const bytes = new Uint8Array(await exported.arrayBuffer());
    const docName = await driveName(input.driveToken, docId, input.fetchImpl);
    const uploaded = await uploadPdf({ token: input.driveToken, name: variationPdfName(docName), folderId: recentQuoteFolder[input.business], bytes, fetchImpl: input.fetchImpl });
    if (!uploaded) return { ok: false, changed: false, status: "", message: "The variation PDF was not saved. Nothing was changed.", http: 502 };
    const properties = variationExportProperties(which, uploaded.id, uploaded.url);
    const saved = await patchNotion(input.pageId, properties, input.notionToken, input.fetchImpl, input.jobId);
    if (!saved) return { ok: false, changed: true, status: "", message: "The PDF is in Recently. The quote was not updated.", http: 502 };
    return { ok: true, changed: true, status: which === "variation1" ? "Pending Approved (variation 1)" : "Pending Approved (variation 2)", message: "The variation PDF is in Recently.", http: 200 };
  }

  const rejecting = input.action === "reject1" || input.action === "reject2";
  const movedAlready = which === "variation1" ? facts.moved1 : facts.moved2;
  if (!rejecting && movedAlready) return { ok: true, changed: false, status: "", message: "This variation PDF is already filed. Nothing was moved.", http: 200 };
  const pdfId = which === "variation1" ? facts.pdf1 : facts.pdf2;
  if (!pdfId) return { ok: true, changed: false, status: "", message: "This variation has no PDF. Nothing was changed.", http: 200 };
  const file = await readDriveFile(input.driveToken, pdfId, input.fetchImpl);
  if (!file) return { ok: false, changed: false, status: "", message: "The variation PDF could not be read. Nothing was changed.", http: 502 };
  const to = rejecting ? quoteDecisionFolders[input.business].reject : quoteDecisionFolders[input.business].approve;
  const plan = quoteParentMove(file.parents, to);
  if ("blocked" in plan) return { ok: false, changed: false, status: "", message: `${plan.blocked} Nothing was changed.`, http: 502 };
  if (!("already" in plan)) {
    const params = new URLSearchParams({ addParents: plan.add, removeParents: plan.remove, supportsAllDrives: "true", fields: "id,parents" });
    const response = await input.fetchImpl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}?${params}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${input.driveToken}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return { ok: false, changed: false, status: "", message: "The variation PDF was not moved. Nothing was changed.", http: 502 };
  }
  if (rejecting) {
    const writes = variationRejectProperties(which);
    const quoteSaved = await patchNotion(input.pageId, writes.quote, input.notionToken, input.fetchImpl, input.jobId);
    if (!quoteSaved) return { ok: false, changed: true, status: "", message: "The PDF is in Cancelled. The quote was not updated.", http: 502 };
    return { ok: true, changed: true, status: writes.status, message: `The variation PDF is in ${input.business === "emoro" ? "Emoro" : "Emporo"} Cancelled. The variation is rejected.`, http: 200 };
  }
  const writes = variationMoveProperties(which);
  const quoteSaved = await patchNotion(input.pageId, writes.quote, input.notionToken, input.fetchImpl, input.jobId);
  if (!quoteSaved) return { ok: false, changed: true, status: "", message: "The PDF is in Approved. The quote was not updated.", http: 502 };
  const jobSaved = await patchNotion(facts.jobPageId, writes.job, input.notionToken, input.fetchImpl, input.jobId);
  if (!jobSaved) return { ok: false, changed: true, status: writes.status, message: "The PDF is in Approved. The job status was not.", http: 502 };
  return { ok: true, changed: true, status: writes.status, message: `The variation PDF is in ${input.business === "emoro" ? "Emoro" : "Emporo"} Approved.`, http: 200 };
}

async function findNamedFile(token: string, name: string, folderId: string, mime: string, fetchImpl: typeof fetch): Promise<string> {
  const fileName = name.trim();
  if (!token || !fileName || !folderId) return "";
  const safe = fileName.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const params = new URLSearchParams({
    q: `name = '${safe}' and '${folderId}' in parents and mimeType = '${mime}' and trashed = false`,
    fields: "files(id)",
    spaces: "drive",
    supportsAllDrives: "true",
    includeItemsFromAllDrives: "true",
    pageSize: "5",
  });
  const response = await fetchImpl(`https://www.googleapis.com/drive/v3/files?${params}`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return "";
  const json = (await response.json()) as { files?: { id?: unknown }[] };
  const id = json.files?.find((file) => typeof file.id === "string" && file.id)?.id;
  return typeof id === "string" ? id : "";
}

/** Files only the Fence PDF. The quote, variations, Aftercare, and the job status stay as they are. */
async function fileFence(input: {
  business: Business;
  jobId: string;
  pageId: string;
  rejecting: boolean;
  fetchImpl: typeof fetch;
  driveToken: string | null;
  notionToken: string;
  facts: QuoteFacts;
}): Promise<VariationResult> {
  if (input.business !== "emoro" || !input.driveToken) {
    return { ok: false, changed: false, status: "", message: "Fence is Emoro only. Nothing was changed.", http: 400 };
  }
  const docName = variationFileName({ business: "emoro", kind: "fence", quoteId: input.facts.quoteId, address: input.facts.address, issueDate: input.facts.issueDate });
  const pdfName = variationPdfName(docName);
  const folders = [recentQuoteFolder.emoro, quoteDecisionFolders.emoro.approve, quoteDecisionFolders.emoro.reject];
  let pdfId = "";
  for (const folder of folders) {
    pdfId = await findNamedFile(input.driveToken, pdfName, folder, "application/pdf", input.fetchImpl);
    if (pdfId) break;
  }
  if (!pdfId) {
    let docId = input.facts.googleDoc;
    if (docId) {
      const current = await driveName(input.driveToken, docId, input.fetchImpl);
      if (current.trim() !== docName.trim()) docId = "";
    }
    if (!docId) docId = await findNamedFile(input.driveToken, docName, quoteWordFolder.emoro, "application/vnd.google-apps.document", input.fetchImpl);
    if (!docId) return { ok: true, changed: false, status: "", message: "Fence has no document. Nothing was changed.", http: 200 };
    const exported = await input.fetchImpl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(docId)}/export?mimeType=${encodeURIComponent("application/pdf")}`, {
      headers: { authorization: `Bearer ${input.driveToken}`, accept: "application/pdf" },
      signal: AbortSignal.timeout(30_000),
    });
    if (!exported.ok) return { ok: false, changed: false, status: "", message: "The Fence PDF was not exported. Nothing was changed.", http: 502 };
    const uploaded = await uploadPdf({ token: input.driveToken, name: pdfName, folderId: recentQuoteFolder.emoro, bytes: new Uint8Array(await exported.arrayBuffer()), fetchImpl: input.fetchImpl });
    if (!uploaded) return { ok: false, changed: false, status: "", message: "The Fence PDF was not saved. Nothing was changed.", http: 502 };
    pdfId = uploaded.id;
  }
  const file = await readDriveFile(input.driveToken, pdfId, input.fetchImpl);
  if (!file) return { ok: false, changed: false, status: "", message: "The Fence PDF could not be read. Nothing was changed.", http: 502 };
  const to = input.rejecting ? quoteDecisionFolders.emoro.reject : quoteDecisionFolders.emoro.approve;
  if (!input.rejecting && file.parents.includes(to)) {
    return { ok: true, changed: false, status: fenceApprovedStatus, message: "This Fence PDF is already filed. Nothing was moved.", http: 200 };
  }
  const plan = quoteParentMove(file.parents, to);
  if ("blocked" in plan) return { ok: false, changed: false, status: "", message: `${plan.blocked} Nothing was changed.`, http: 502 };
  if (!("already" in plan)) {
    const params = new URLSearchParams({ addParents: plan.add, removeParents: plan.remove, supportsAllDrives: "true", fields: "id,parents" });
    const response = await input.fetchImpl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}?${params}`, {
      method: "PATCH",
      headers: { authorization: `Bearer ${input.driveToken}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) return { ok: false, changed: false, status: "", message: "The Fence PDF was not moved. Nothing was changed.", http: 502 };
  }
  const status = input.rejecting ? fenceRejectedStatus : fenceApprovedStatus;
  const quoteSaved = await patchNotion(input.pageId, { Status: { select: { name: status } } }, input.notionToken, input.fetchImpl, input.jobId);
  if (!quoteSaved) return { ok: false, changed: true, status: "", message: `The Fence PDF is in ${input.rejecting ? "Cancelled" : "Approved"}. The quote was not updated.`, http: 502 };
  return {
    ok: true,
    changed: true,
    status,
    message: input.rejecting ? "The Fence PDF is in Emoro Cancelled. Fence is rejected." : "The Fence PDF is in Emoro Approved.",
    http: 200,
  };
}
