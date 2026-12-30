import {openN2AutomationGuard} from "@/lib/platform/cutover/n2-automation";
import { businessLabel, type ApplyVoucherResult, type Business, type JobsResult } from "@/lib/jobs-app/types";
import { cleanVoucherCode, decideNativeVoucher, notionPageId } from "@/lib/jobs-app/voucher";
import { normalizePhone } from "@/lib/jobs-app/phones";
import { smsJobContacts } from "@/lib/sms-reply-jobs";
import type { Query } from "@/lib/jobs/queries";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { productionBranchId, testBranchId } from "@/lib/platform/automations/types";
import { isTestJob } from "@/lib/platform/test-job";
import { nativeVouchersAllowed, nativeVouchersEnabled, voucherExpiresAt, voucherNoteText } from "@/lib/platform/vouchers/plan";

export type VoucherRow = {
  code: string;
  job_id: string;
  business: string;
  phone: string;
  address: string;
  amount: string | number;
  issued_at: Date | string;
  expires_at: Date | string | null;
  status: string;
  redeemed_job_id: string;
  redeemed_at: Date | string | null;
  notes: string;
};

export async function openVoucherQuery(): Promise<{ query: Query; branch: string } | { refused: string }> {
  const opened = await openBillingQuery();
  if (!opened || opened.branch === productionBranchId || opened.branch !== testBranchId) {
    return { refused: "Refusing the production database. Nothing was written." };
  }
  return opened;
}

function notionHeaders(): Record<string, string> | null {
  const secret = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!secret) return null;
  return { authorization: `Bearer ${secret}`, "content-type": "application/json", "notion-version": "2025-09-03" };
}

async function noteJob(jobId: string, text: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  if (await neonOwnsJobId(jobId)) {
    const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
    const opened = await openBillingQuery().catch(() => null);
    if (!opened) return false;
    const { writeOwnedJobComment } = await import("@/lib/platform/cutover/owned-visit");
    return writeOwnedJobComment({
      jobId,
      text,
      query: opened.query,
      notionComment: async () => false,
    });
  }
  const headers = notionHeaders();
  const id = notionPageId(jobId) ?? jobId.replace(/-/g, "");
  if (!headers || !id) return false;
  const response = await fetchImpl("https://api.notion.com/v1/comments", {
    method: "POST",
    headers,
    body: JSON.stringify({ parent: { page_id: id }, rich_text: [{ type: "text", text: { content: text.slice(0, 1900) } }] }),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  return Boolean(response?.ok);
}

function testPhone(phones: readonly string[]): string {
  return phones.map((phone) => normalizePhone(phone)).find((phone) => phone && isTestJob(phone)) ?? "";
}

export const voucherDatabaseId = "41e91037-f9ca-8187-aecb-e1fb149c2e1c";

async function ownedJobUrl(jobId: string, business: Business, query: Query | null): Promise<string> {
  const fallback = `https://www.notion.so/${jobId.replace(/-/g, "")}`;
  if (!query) return fallback;
  const { mappedNotionId } = await import("@/lib/platform/cutover/backup");
  const { jobNotionHref } = await import("@/lib/jobs-app/next-step");
  const mapped = await mappedNotionId(query, jobId).catch(() => "");
  const compact = jobId.replace(/-/g, "").toLowerCase();
  const hyphenated = /^[0-9a-f]{32}$/.test(compact)
    ? `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`
    : jobId;
  const nativeRows = await query<{ native_source: string | null }>(
    `SELECT native_source FROM platform.jobs WHERE notion_id = $1 OR notion_id = $2 OR notion_id = $3 LIMIT 1`,
    [jobId, compact, hyphenated],
  ).catch(() => []);
  const native = nativeRows[0]?.native_source === "native";
  if (!native && !mapped) return fallback;
  const href = jobNotionHref({ jobId, business, native: native || Boolean(mapped), notionPageId: mapped });
  return href.startsWith("/") ? `https://www.orosvc.com${href}` : href || fallback;
}

export function notionVoucherBody(input: { code: string; business: Business; jobId: string; address: string; names: string; phones: string; issued: string; expiry: string; jobUrl?: string }): Record<string, unknown> {
  const jobId = input.jobId.replace(/-/g, "");
  const jobUrl = input.jobUrl?.trim() || `https://www.notion.so/${jobId}`;
  return {
    parent: { database_id: voucherDatabaseId },
    properties: {
      Code: { title: [{ text: { content: input.code } }] },
      Business: { select: { name: input.business === "emporo" ? "Emporo" : "Emoro" } },
      "Job URL": { url: jobUrl },
      "Job ID": { rich_text: [{ text: { content: input.jobId } }] },
      ...(input.business === "emoro" ? { "Job (Emoro)": { relation: [{ id: input.jobId }] } } : {}),
      Address: { rich_text: [{ text: { content: input.address } }] },
      "Tenant names": { rich_text: [{ text: { content: input.names } }] },
      "Tenant phones": { rich_text: [{ text: { content: input.phones } }] },
      Value: { number: 60 },
      Issued: { date: { start: input.issued } },
      Expiry: { date: { start: input.expiry } },
      Status: { select: { name: "Active" } },
    },
  };
}

export function voucherIsoDay(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

/** True when this job already has a voucher row. A failed read counts as existing so a second row is not created. */
export async function jobHasVoucher(business: Business, jobId: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  try{const guard=await openN2AutomationGuard();if(await guard?.(jobId))return true}catch{return true}
  const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
  if (await neonOwnsJobId(jobId)) {
    const opened = await openVoucherQuery();
    if ("refused" in opened) return true;
    const rows = await opened.query<{ code: string }>(
      `SELECT code FROM platform.vouchers WHERE replace(job_id, '-', '') = replace($1, '-', '') LIMIT 1`,
      [jobId],
    ).catch(() => null);
    if (!rows) return true;
    return rows.length > 0;
  }
  const headers = notionHeaders();
  if (!headers) return true;
  const filter = business === "emoro"
    ? { property: "Job (Emoro)", relation: { contains: jobId.replace(/-/g, "") } }
    : { property: "Job ID", rich_text: { equals: jobId } };
  const response = await fetchImpl(`https://api.notion.com/v1/data_sources/${voucherDatabaseId}/query`, {
    method: "POST",
    headers,
    body: JSON.stringify({ page_size: 1, filter }),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  if (!response?.ok) return true;
  const json = (await response.json().catch(() => null)) as { results?: unknown[] } | null;
  return (json?.results?.length ?? 0) > 0;
}

export async function createNotionVoucher(input: { code: string; business: Business; jobId: string; address: string; names: string; phones: string; now?: Date; fetchImpl?: typeof fetch }): Promise<boolean> {
  try{const guard=await openN2AutomationGuard();if(await guard?.(input.jobId))return false}catch{return false}
  const headers = notionHeaders();
  if (!headers) return false;
  const now = input.now ?? new Date();
  const response = await (input.fetchImpl ?? fetch)("https://api.notion.com/v1/pages", {
    method: "POST",
    headers,
    body: JSON.stringify(notionVoucherBody({
      code: input.code,
      business: input.business,
      jobId: input.jobId,
      address: input.address,
      names: input.names,
      phones: input.phones,
      issued: voucherIsoDay(now),
      expiry: voucherIsoDay(voucherExpiresAt(now)),
    })),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  return Boolean(response?.ok);
}

/** Records the Leave voucher. A real leave writes the copy even when the voucher flag is off, and also writes Notion. */
export async function recordIssuedVoucher(input: {
  code: string;
  jobId: string;
  business: Business;
  phones: readonly string[];
  address: string;
  names?: string;
  now?: Date;
  env?: object;
  recordCopy?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<{ saved: boolean }> {
  try{const guard=await openN2AutomationGuard(undefined,input.env);if(await guard?.(input.jobId))return {saved:false}}catch{return {saved:false}}
  const code = cleanVoucherCode(input.code);
  const realLeave = input.recordCopy === true;
  if (!code || (!realLeave && !nativeVouchersAllowed(input.phones, input.env))) return { saved: false };
  const opened = await openVoucherQuery();
  const now = input.now ?? new Date();
  const expires = voucherExpiresAt(now);
  let saved = false;
  if (!("refused" in opened)) {
    const phone = testPhone(input.phones) || input.phones.find((phone) => phone.trim()) || "";
    const inserted = await opened.query<{ code: string }>(
      `INSERT INTO platform.vouchers (code, job_id, business, phone, address, amount, issued_at, expires_at, status, notes)
       VALUES ($1, $2, $3, $4, $5, 60, $6, $7, 'issued', '')
       ON CONFLICT (code) DO NOTHING
       RETURNING code`,
      [code, input.jobId, input.business, phone, input.address.slice(0, 300), now.toISOString(), expires.toISOString()],
    );
    saved = Boolean(inserted[0]);
    if (saved) await noteJob(input.jobId, voucherNoteText({ code, amount: 60, expiresAt: expires, status: "issued" }), input.fetchImpl);
  }
  if (realLeave) {
    const { neonOwnsJobId } = await import("@/lib/platform/cutover/owned-check");
    if (await neonOwnsJobId(input.jobId)) {
      const { enqueueNotionBackup } = await import("@/lib/platform/cutover/outbox");
      const body = notionVoucherBody({
        code,
        business: input.business,
        jobId: input.jobId,
        address: input.address,
        names: input.names ?? "",
        phones: input.phones.filter((phone) => phone.trim()).join(", "),
        issued: voucherIsoDay(now),
        expiry: voucherIsoDay(expires),
        jobUrl: await ownedJobUrl(input.jobId, input.business, "refused" in opened ? null : opened.query),
      });
      await enqueueNotionBackup({
        kind: "job",
        business: input.business,
        notionId: code,
        payload: {
          create: {
            databaseId: voucherDatabaseId,
            localId: code,
            properties: body.properties ?? {},
          },
        },
        query: "refused" in opened ? null : opened.query,
      });
    } else {
      await createNotionVoucher({
        code,
        business: input.business,
        jobId: input.jobId,
        address: input.address,
        names: input.names ?? "",
        phones: input.phones.filter((phone) => phone.trim()).join(", "),
        now,
        fetchImpl: input.fetchImpl,
      });
    }
  }
  return { saved };
}

export async function listVouchers(): Promise<{ rows: VoucherRow[]; note: string }> {
  const opened = await openVoucherQuery();
  if ("refused" in opened) return { rows: [], note: opened.refused };
  const rows = await opened.query<VoucherRow>(
    `SELECT code, job_id, business, phone, address, amount, issued_at, expires_at, status, redeemed_job_id, redeemed_at, notes
     FROM platform.vouchers ORDER BY issued_at DESC LIMIT 100`,
  );
  return { rows, note: "The test database is connected." };
}

export async function voidVoucher(code: string): Promise<{ ok: boolean; message: string }> {
  const cleaned = cleanVoucherCode(code);
  if (!cleaned) return { ok: false, message: "Enter a voucher code." };
  const opened = await openVoucherQuery();
  if ("refused" in opened) return { ok: false, message: opened.refused };
  const updated = await opened.query<{ code: string; job_id: string }>(
    `UPDATE platform.vouchers SET status = 'void', notes = CASE WHEN notes = '' THEN 'Voided by staff.' ELSE notes END
     WHERE code = $1 AND status = 'issued'
     RETURNING code, job_id`,
    [cleaned],
  );
  const row = updated[0];
  if (!row) return { ok: false, message: "That voucher is not waiting to be voided." };
  await noteJob(row.job_id, voucherNoteText({ code: cleaned, amount: 60, expiresAt: new Date(), status: "void" }));
  return { ok: true, message: "Voided." };
}

/** Null means this apply still belongs to Make. A TEST job with the flag on never calls Make. */
export async function redeemNativeVoucher(input: {
  jobRef: string;
  code: string;
  business: Business;
  fetchImpl?: typeof fetch;
  env?: object;
  now?: Date;
}): Promise<JobsResult<ApplyVoucherResult> | null> {
  const jobId = notionPageId(input.jobRef);
  try{const guard=await openN2AutomationGuard(undefined,input.env);if(guard&&await guard(jobId))return {status:409,body:{ok:false,error:"upstream",message:"This historical job requires a reviewed voucher action."}}}catch{return {status:503,body:{ok:false,error:"upstream",message:"Job authority could not be verified."}}}
  if (!nativeVouchersEnabled(input.env)) return null;
  const code = cleanVoucherCode(input.code);
  if (!jobId || !code) return null;
  const contacts = await smsJobContacts(input.business, jobId, input.fetchImpl, true);
  const phones = contacts.body.ok ? contacts.body.contacts.map((contact) => contact.phone) : [];
  if (!nativeVouchersAllowed(phones, input.env)) return null;
  const opened = await openVoucherQuery();
  if ("refused" in opened) {
    return { status: 503, body: { ok: false, error: "upstream", message: opened.refused } };
  }
  const found = await opened.query<VoucherRow>(`SELECT code, phone, status, expires_at FROM platform.vouchers WHERE code = $1`, [code]);
  const row = found[0] ?? null;
  const decision = decideNativeVoucher(row ? { status: row.status, expiresAt: row.expires_at, phone: row.phone } : null, phones, input.now);
  if (!decision.ok) return { status: 400, body: { ok: false, error: "voucher", message: decision.message } };
  const marked = await opened.query<{ code: string }>(
    `UPDATE platform.vouchers SET status = 'redeemed', redeemed_job_id = $2, redeemed_at = now()
     WHERE code = $1 AND status = 'issued'
     RETURNING code`,
    [code, jobId],
  );
  if (!marked[0]) return { status: 400, body: { ok: false, error: "voucher", message: "This voucher was already used." } };
  const noted = await noteJob(jobId, voucherNoteText({ code, amount: 60, expiresAt: new Date(), status: "redeemed" }), input.fetchImpl);
  const body: ApplyVoucherResult = {
    ok: true,
    mode: "applyVoucher",
    business: input.business,
    brand: businessLabel(input.business),
    jobId,
    jobUrl: await ownedJobUrl(jobId, input.business, opened.query),
    jobTitle: "",
    voucherStatus: "redeemed",
    voucherCode: code,
    voucherValue: 60,
    voucherBusiness: input.business,
    voucherRedeemedDate: new Date().toISOString().slice(0, 10),
    voucherMessage: decision.warning || "Voucher applied.",
    noteWritten: noted,
  };
  return { status: 200, body };
}
