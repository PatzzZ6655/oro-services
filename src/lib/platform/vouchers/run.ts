import { readFileSync } from "node:fs";
import { join } from "node:path";

import { businessLabel, type ApplyVoucherResult, type Business, type JobsResult } from "@/lib/jobs-app/types";
import { cleanVoucherCode, decideNativeVoucher, notionPageId } from "@/lib/jobs-app/voucher";
import { normalizePhone } from "@/lib/jobs-app/phones";
import { smsJobContacts } from "@/lib/sms-reply-jobs";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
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

function ensureSql(): string[] {
  return sqlStatements(readFileSync(join(process.cwd(), "db/migrations/034_platform_vouchers.sql"), "utf8"));
}

export async function ensureVoucherTable(query: Query): Promise<void> {
  for (const statement of ensureSql()) await query(statement);
}

export async function openVoucherQuery(): Promise<{ query: Query; branch: string } | { refused: string }> {
  const opened = await openBillingQuery();
  if (!opened || opened.branch === productionBranchId || opened.branch !== testBranchId) {
    return { refused: "Refusing the production database. Nothing was written." };
  }
  await ensureVoucherTable(opened.query);
  return opened;
}

function notionHeaders(): Record<string, string> | null {
  const secret = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!secret) return null;
  return { authorization: `Bearer ${secret}`, "content-type": "application/json", "notion-version": "2025-09-03" };
}

async function noteJob(jobId: string, text: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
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

/** Records the Leave voucher. Does nothing when the flag is off or the phone is not the test mobile. */
export async function recordIssuedVoucher(input: {
  code: string;
  jobId: string;
  business: Business;
  phones: readonly string[];
  address: string;
  now?: Date;
  env?: object;
}): Promise<{ saved: boolean }> {
  const code = cleanVoucherCode(input.code);
  if (!code || !nativeVouchersAllowed(input.phones, input.env)) return { saved: false };
  const opened = await openVoucherQuery();
  if ("refused" in opened) return { saved: false };
  const now = input.now ?? new Date();
  const expires = voucherExpiresAt(now);
  const phone = testPhone(input.phones);
  const inserted = await opened.query<{ code: string }>(
    `INSERT INTO platform.vouchers (code, job_id, business, phone, address, amount, issued_at, expires_at, status, notes)
     VALUES ($1, $2, $3, $4, $5, 60, $6, $7, 'issued', '')
     ON CONFLICT (code) DO NOTHING
     RETURNING code`,
    [code, input.jobId, input.business, phone, input.address.slice(0, 300), now.toISOString(), expires.toISOString()],
  );
  if (inserted[0]) {
    await noteJob(input.jobId, voucherNoteText({ code, amount: 60, expiresAt: expires, status: "issued" }));
  }
  return { saved: Boolean(inserted[0]) };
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
  if (!nativeVouchersEnabled(input.env)) return null;
  const jobId = notionPageId(input.jobRef);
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
    jobUrl: `https://www.notion.so/${jobId}`,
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
