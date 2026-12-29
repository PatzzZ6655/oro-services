import { createHash } from "node:crypto";
import { invoiceTemplates, invoiceTemplateId, templateNameMatches } from "@/lib/platform/billing/invoice-copy";
import { a9CopyIdSet } from "@/lib/platform/invoices/a9-v4-copy-registry";
import { A8_ISOLATED_FOLDER_ID, originalInvoiceTemplateIdSet, protectedFolderIdSet, A8_V4_KINDS } from "@/lib/platform/invoices/native-v4-ids";
import { extractA9DocsText } from "@/lib/platform/invoices/a9-document-content";
import { invoiceEditorEntity } from "@/lib/platform/invoices/editor/entities";
import { primaryPriceListToken } from "@/lib/platform/service-catalogue/price-list-token";
import type { InvoiceBusiness, InvoiceKind } from "@/lib/platform/invoices/tokens";

export const A10_TEMPLATE_FLAG = "INVOICE_A10_V4_TEMPLATES_ENABLED";
export const A10_TEMPLATE_MANIFEST = "INVOICE_A10_V4_TEMPLATE_MANIFEST";
export const A10_TEMPLATE_MANIFEST_SHA = "INVOICE_A10_V4_TEMPLATE_MANIFEST_SHA256";
const brands = ["emoro", "emporo"] as const;
const idPattern = /^[A-Za-z0-9_-]{10,}$/;
const shaPattern = /^[a-f0-9]{64}$/;
const MIME = "application/vnd.google-apps.document";
type Env = Record<string, string | undefined>;

export type A10Template = {
  business: InvoiceBusiness;
  kind: InvoiceKind;
  docId: string;
  originalId: string;
  parentId: string;
  driveVersion: string;
  textSha256: string;
  priceListQr?: boolean;
};
export type A10TemplateSelection = { mode: "legacy"; docId: string } | { mode: "v4"; docId: string; template: A10Template } | { mode: "blocked"; reason: string };

export function a10Sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function a10Enabled(env: object = process.env): boolean {
  return (env as Env)[A10_TEMPLATE_FLAG] === "1";
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

function validId(v: unknown): v is string {
  return typeof v === "string" && idPattern.test(v);
}

/** No existing template or test-copy ID can be selected by a production manifest. */
function forbiddenIds(): Set<string> {
  return new Set([...originalInvoiceTemplateIdSet(), ...protectedFolderIdSet(), ...a9CopyIdSet(), A8_ISOLATED_FOLDER_ID]);
}

/** The complete, separately approved manifest is server-only and raw-byte digest pinned. */
export function parseA10Manifest(env: object): readonly A10Template[] | null {
  const raw = (env as Env)[A10_TEMPLATE_MANIFEST] ?? "";
  const digest = (env as Env)[A10_TEMPLATE_MANIFEST_SHA] ?? "";
  if (raw.length > 50_000 || !shaPattern.test(digest) || a10Sha256(raw) !== digest) return null;
  try {
    const root: unknown = JSON.parse(raw);
    if (!isRecord(root) || root.schema !== "oro-a10-v1" || !Array.isArray(root.templates) || root.templates.length !== 10) return null;
    const primaryToken = primaryPriceListToken(env as Env);
    const expectedPriceListHash = primaryToken ? a10Sha256(primaryToken) : "";
    if ((root.priceListTokenSha256 ?? "") !== expectedPriceListHash) return null;
    const result: A10Template[] = [];
    const forbidden = forbiddenIds();
    const docs = new Set<string>();
    const usedSlots = new Set<string>();
    const brandParent = new Map<InvoiceBusiness, string>();
    for (const item of root.templates) {
      if (!isRecord(item)) return null;
      const { business, kind, docId, originalId, parentId, driveVersion, textSha256 } = item;
      if (business !== "emoro" && business !== "emporo") return null;
      if (!A8_V4_KINDS.includes(kind as InvoiceKind)) return null;
      const typedKind = kind as InvoiceKind;
      const slot = business + ":" + typedKind;
      const priceListQr = Boolean(primaryToken && (typedKind === "general" || typedKind === "final"));
      if ((item.priceListQr ?? false) !== priceListQr) return null;
      if (usedSlots.has(slot) || !validId(docId) || !validId(parentId) || forbidden.has(docId) || forbidden.has(parentId) || docs.has(docId) || docId === parentId) return null;
      if (originalId !== invoiceTemplates[business][typedKind] || typeof driveVersion !== "string" || !/^\d+$/.test(driveVersion) || typeof textSha256 !== "string" || !shaPattern.test(textSha256)) return null;
      if (brandParent.has(business) && brandParent.get(business) !== parentId) return null;
      brandParent.set(business, parentId);
      docs.add(docId);
      usedSlots.add(slot);
      result.push({ business, kind: typedKind, docId, originalId: invoiceTemplates[business][typedKind], parentId, driveVersion, textSha256, ...(priceListQr ? { priceListQr: true } : {}) });
    }
    if (brandParent.size !== 2 || new Set(brandParent.values()).size !== 2 || [...brandParent.values()].some(id => docs.has(id))) return null;
    if (!brands.every(b => A8_V4_KINDS.every(k => usedSlots.has(b + ":" + k)))) return null;
    return result;
  } catch {
    return null;
  }
}

export function selectA10Template(input: { business: InvoiceBusiness; kind: string; realInvoice: boolean; env?: object }): A10TemplateSelection {
  if (!input.realInvoice || !a10Enabled(input.env)) return { mode: "legacy", docId: invoiceTemplateId(input.business, input.kind) };
  const templates = parseA10Manifest(input.env ?? process.env);
  const record = templates?.find(row => row.business === input.business && row.kind === input.kind);
  return record ? { mode: "v4", docId: record.docId, template: record } : { mode: "blocked", reason: "V4 template mapping is incomplete or unverified." };
}

export function a10TemplateDocForbidden(docId: string, env: object = process.env): boolean {
  return forbiddenIds().has(docId) || Boolean(parseA10Manifest(env)?.some(record => record.docId === docId || record.parentId === docId));
}

const common = ["property_address", "invoice_date"];
const stageTokens = [1,2,3,4].flatMap(index => ["ex_gst","gst","inc_gst","status"].map(suffix => "stage" + index + "_" + suffix));
const requiredByKind: Record<InvoiceKind, readonly string[]> = {
  general: ["customer_name","invoice_number","due_date","labour_amount","materials_amount","subtotal_ex_gst","gst_amount","total_inc_gst"],
  final: ["customer_name","due_date","job_description","tasks_completed","deposit_paid_ex_gst","balance_ex_gst","gst_on_balance","balance_due_inc_gst"],
  deposit: ["client_name","scope_area","project_total_excl","project_total_incl","deposit_excl","gst_on_deposit","deposit_total_incl","balance_incl"],
  stage1: ["customer_name","job_description","project_total_ex_gst","project_gst","project_total_inc_gst","amount_due_now_inc_gst",...stageTokens],
  stage2: ["customer_name","job_description","project_total_ex_gst","project_gst","project_total_inc_gst","amount_due_now_inc_gst",...stageTokens],
};
function containsDigits(text: string, value: string): boolean {
  const digits = value.replace(/\D/g, "");
  return digits.length > 0 && new RegExp("(?<!\\d)" + digits.split("").join("[\\s-]*") + "(?!\\d)").test(text);
}

/** A filled synthetic proof is not a blank template. Validate content without logging it. */
export function assertA10PaymentIdentity(record: A10Template, text: string): void {
  const entity = invoiceEditorEntity(record.business);
  const other = invoiceEditorEntity(record.business === "emoro" ? "emporo" : "emoro");
  if (!text.includes(entity.tradingName) || text.includes(other.tradingName) ||
      !containsDigits(text, entity.abn) || !containsDigits(text, entity.bank.bsb) ||
      !containsDigits(text, entity.bank.accountNumber) || containsDigits(text, other.bank.accountNumber)) {
    throw new Error("V4 template company or payment identity mismatch.");
  }
  const priceListLabel = /(?:^|\n)\s*Price List\s*(?:\n|$)/i.test(text);
  if (!/(?:^|\n)\s*Terms\s*(?:\n|$)/i.test(text) || priceListLabel !== Boolean(record.priceListQr) || (record.priceListQr && record.kind !== "general" && record.kind !== "final")) {
    throw new Error("V4 QR label policy mismatch.");
  }
}

export function assertA10BlankTemplateText(record: A10Template, text: string): void {
  assertA10PaymentIdentity(record,text);
  if (/\b(?:SYNTH-[A-Z0-9_-]+|TEST_INV_[A-Z0-9_-]+|TEST_CUSTOMER|TEST PROPERTY)\b/i.test(text) ||
      ![...common, ...requiredByKind[record.kind]].every(token => text.includes(token)) ||
      !/(?:invoice_number|invoice_no)/.test(text)) {
    throw new Error("V4 template is not a blank verified template.");
  }
  if (record.kind === "deposit" && (!/30 days/i.test(text) || !/once the deposit has been received/i.test(text) ||
      !/material procurement/i.test(text) || !/required tradespeople/i.test(text))) {
    throw new Error("V4 deposit payment terms need verification.");
  }
  if (a10Sha256(text) !== record.textSha256) throw new Error("V4 template text verification failed.");
}

async function readJson(url: string, token: string, fetchImpl: typeof fetch): Promise<Record<string, unknown>> {
  if (!token.trim()) throw new Error("Drive is not connected.");
  const response = await fetchImpl(url, { method: "GET", headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error("V4 template verification unavailable.");
  const data: unknown = await response.json();
  if (!isRecord(data)) throw new Error("V4 template metadata invalid.");
  return data;
}

function driveFileUrl(id: string): string {
  return `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?supportsAllDrives=true&fields=id,name,mimeType,parents,version,trashed,shared`;
}

function assertDriveMetadata(record: A10Template, data: Record<string, unknown>): void {
  if (data.id !== record.docId || data.mimeType !== MIME || data.trashed !== false || data.shared !== false ||
      !Array.isArray(data.parents) || data.parents.length !== 1 || data.parents[0] !== record.parentId ||
      String(data.version) !== record.driveVersion || typeof data.name !== "string" || !templateNameMatches(record.kind, data.name) ||
      !data.name.toLowerCase().includes(record.business)) {
    throw new Error("V4 template version or location mismatch.");
  }
}

/** Verify the actual Drive version around a Docs text read, without editing the source. */
export async function verifyA10Template(record: A10Template, token: string, fetchImpl: typeof fetch): Promise<void> {
  assertDriveMetadata(record, await readJson(driveFileUrl(record.docId), token, fetchImpl));
  const document = await readJson(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(record.docId)}`, token, fetchImpl);
  if (document.documentId !== record.docId) throw new Error("V4 template document mismatch.");
  assertA10BlankTemplateText(record, extractA9DocsText(document));
  assertDriveMetadata(record, await readJson(driveFileUrl(record.docId), token, fetchImpl));
}

/** Before writing any copy, recheck source version, sandboxed copied parent and copied text. */
export async function verifyA10ExistingDraft(input: { docId: string; expectedParentId: string; token: string; fetchImpl: typeof fetch; env: object }): Promise<void> {
  if (!validId(input.docId) || a10TemplateDocForbidden(input.docId, input.env)) throw new Error("V4 draft copy identity invalid.");
  const meta = await readJson(driveFileUrl(input.docId), input.token, input.fetchImpl);
  if (meta.id !== input.docId || meta.mimeType !== MIME || meta.trashed !== false || !Array.isArray(meta.parents) || meta.parents.length !== 1 || meta.parents[0] !== input.expectedParentId) throw new Error("V4 draft copy location invalid.");
}

export async function verifyA10DraftCopy(input: { record: A10Template; docId: string; expectedParentId: string; token: string; fetchImpl: typeof fetch; env: object }): Promise<void> {
  await verifyA10ExistingDraft(input);
  const document = await readJson(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(input.docId)}`, input.token, input.fetchImpl);
  if (document.documentId !== input.docId) throw new Error("V4 draft copy document mismatch.");
  assertA10BlankTemplateText(input.record, extractA9DocsText(document));
  assertDriveMetadata(input.record, await readJson(driveFileUrl(input.record.docId), input.token, input.fetchImpl));
}

type LayoutElement = {startIndex?: number;endIndex?: number;paragraph?: {elements?: Array<{textRun?: {content?: string};inlineObjectElement?: unknown}>};table?: {tableRows?: Array<{tableCells?: Array<{content?: LayoutElement[]}>}>}};
type A10LayoutEdit = Record<string, unknown>;
function emptyParagraph(element: LayoutElement): boolean {
  return Boolean(element.paragraph && (element.paragraph.elements ?? []).length > 0 &&
    (element.paragraph.elements ?? []).every(run => Boolean(run.textRun) && !run.inlineObjectElement &&
      !(run.textRun?.content ?? "").trim()));
}

/** Compact only redundant empty paragraphs after filling. Keep one gap between modules,
 * the final mandatory paragraph in each cell, and all image/QR paragraphs.
 */
export function a10PostFillLayoutEdits(doc: unknown): A10LayoutEdit[] {
  const root = doc as {body?: {content?: LayoutElement[]}};
  const content = root.body?.content ?? [];
  const spaces: Array<{startIndex:number;endIndex:number}> = [];
  const layouts: A10LayoutEdit[] = [];
  const remove = (element: LayoutElement) => {
    if (typeof element.startIndex !== "number" || typeof element.endIndex !== "number" || element.endIndex - element.startIndex !== 1) return;
    spaces.push({startIndex:element.startIndex,endIndex:element.endIndex});
  };
  for (let i=0;i<content.length-1;i++) {
    if (i>0 && emptyParagraph(content[i]!) && emptyParagraph(content[i-1]!)) remove(content[i]!);
    const element=content[i]!;
    const rows=element.table?.tableRows;
    if (!rows) continue;
    const first=rows[0]?.tableCells?.[0]?.content?.[0]?.paragraph?.elements?.map(run=>run.textRun?.content??"").join("").trim()??"";
    if (/^(?:WORK COMPLETED|PROJECT SCOPE)$/i.test(first)) {
      for(const row of rows) for(const cell of row.tableCells??[]) {
        const elements=cell.content??[];
        for(const p of elements) {
          const text = p.paragraph?.elements?.map(run=>run.textRun?.content??"").join("").trim()??"";
          if (text && typeof p.startIndex==="number" && typeof p.endIndex==="number" && p.endIndex>p.startIndex+1) {
            const range={startIndex:p.startIndex,endIndex:p.endIndex-1};
            if (/^(?:WORK COMPLETED|PROJECT SCOPE|Primary Objective|Tasks Completed|Recommendation)$/i.test(text)) {
              layouts.push({updateParagraphStyle:{range,paragraphStyle:{keepWithNext:true},fields:"keepWithNext"}});
            } else {
              layouts.push({updateTextStyle:{range,textStyle:{bold:false},fields:"bold"}});
            }
          }
        }
        for(let j=0;j<elements.length-1;j++) {
          if(!emptyParagraph(elements[j]!)) continue;
          const next=elements[j+1]!;
          // Strip a run of trailing empty replacement paragraphs down to the
          // compulsory final one; preserve a single interior separator.
          if(emptyParagraph(next)) remove(elements[j]!);
        }
      }
    }
    if (/^PAYMENT TERMS$/i.test(first) && typeof element.startIndex === "number") {
      // Keep the actual bank/QR row intact when the content flows across pages.
      layouts.push({updateTableRowStyle:{tableStartLocation:{index:element.startIndex},rowIndices:[rows.length-1],tableRowStyle:{preventOverflow:true},fields:"preventOverflow"}});
    }
  }
  // Compact redundant separators without deleting mandatory newlines at table boundaries.
  return [...layouts,...spaces.flatMap(range=>[
    {updateParagraphStyle:{range,paragraphStyle:{spaceAbove:{magnitude:0,unit:"PT"},spaceBelow:{magnitude:0,unit:"PT"},lineSpacing:100},fields:"spaceAbove,spaceBelow,lineSpacing"}},
    {updateTextStyle:{range,textStyle:{fontSize:{magnitude:1,unit:"PT"}},fields:"fontSize"}},
  ])];
}

/** Read-only handoff: fill missing Drive versions without modifying reviewed documents.
 * Inputs carry already independently reviewed text hashes and modified times. A changed
 * template is never blessed merely because it can still be read.
 */
export async function freezeA10CandidateManifest(input: {rawSkeleton:string; expectedSha256:string; token:string; fetchImpl:typeof fetch; env?:object}): Promise<{manifest:string;sha256:string}> {
  if (!shaPattern.test(input.expectedSha256) || a10Sha256(input.rawSkeleton)!==input.expectedSha256) throw new Error("A10 skeleton checksum mismatch.");
  const skeleton:unknown=JSON.parse(input.rawSkeleton);
  if (!isRecord(skeleton) || skeleton.schema!=="oro-a10-v1" || !Array.isArray(skeleton.templates) || skeleton.templates.length!==10) throw new Error("A10 skeleton incomplete.");
  const provisional = JSON.stringify({...skeleton,templates:skeleton.templates.map(item=>isRecord(item)?{...item,driveVersion:"0"}:item)});
  const env = input.env ?? {};
  const prechecked=parseA10Manifest({...env,[A10_TEMPLATE_MANIFEST]:provisional,[A10_TEMPLATE_MANIFEST_SHA]:a10Sha256(provisional)});
  if (!prechecked) throw new Error("A10 skeleton does not satisfy mapping policy.");
  const records:A10Template[]=[];
  for(const row of prechecked) {
    const expected=skeleton.templates.find(item=>isRecord(item)&&item.docId===row.docId);
    if (!isRecord(expected) || typeof expected.modifiedTime!=="string" || !expected.modifiedTime) throw new Error("A10 candidate modification pin required.");
    const meta=await readJson(driveFileUrl(row.docId)+"%2CmodifiedTime",input.token,input.fetchImpl);
    if (meta.modifiedTime!==expected.modifiedTime || typeof meta.version!=="string" || !/^\d+$/.test(meta.version) || meta.version==="0") {
      throw new Error("A10 candidate changed or Drive version unavailable.");
    }
    const record={...row,driveVersion:meta.version};
    await verifyA10Template(record,input.token,input.fetchImpl);
    records.push(record);
  }
  const manifest=JSON.stringify({schema:"oro-a10-v1",priceListTokenSha256:skeleton.priceListTokenSha256??"",templates:records});
  const sha256=a10Sha256(manifest);
  if (!parseA10Manifest({...env,[A10_TEMPLATE_MANIFEST]:manifest,[A10_TEMPLATE_MANIFEST_SHA]:sha256})) throw new Error("A10 frozen manifest invalid.");
  return {manifest,sha256};
}
