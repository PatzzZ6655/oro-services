import { databaseConnectionString } from "@/lib/jobs/connection";
import type { Query } from "@/lib/jobs/queries";
import { createNeonQuery } from "@/lib/platform/neon-query";
import { platformDatabaseDecision, testBranchId } from "@/lib/platform/automations/types";
import { admitIsolatedLocalPg, isolatedLocalRuntimeBlocked, isolatedLocalUrlShape } from "@/lib/platform/isolated-local-pg";
import { isShadowEligible } from "@/lib/platform/billing/gate";
import { quoteMoneyFields } from "@/lib/platform/billing/money";
import { recordBillingShadow } from "@/lib/platform/billing/record";
import { shadowDisplay } from "@/lib/platform/billing/list";
import type { BillingBusiness, BillingJob } from "@/lib/platform/billing/types";
import type { EmailQuote } from "@/lib/platform/billing/quote-flow";

function localPostgresUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.trim().toLowerCase();
    return host === "localhost" || host === "127.0.0.1";
  } catch {
    return false;
  }
}

export async function openBillingQuery(): Promise<{ query: Query; branch: string } | null> {
  const url = process.env.PLATFORM_DATABASE_URL?.trim() ?? "";
  if (platformDatabaseDecision(url) !== "check") return null;
  try {
    if (isolatedLocalUrlShape(url).ok) {
      if (isolatedLocalRuntimeBlocked()) return null;
      const { createLocalPgQuery } = await import("@/lib/platform/local-pg-query");
      const query = createLocalPgQuery(url);
      if (!(await admitIsolatedLocalPg(url, query))) return null;
      // Original copy-branch gates still require the exact Neon test branch id.
      // This value is reported only after loopback a2_* admission succeeds.
      return { query, branch: testBranchId };
    }
    if (localPostgresUrl(url)) {
      const { createLocalPgQuery } = await import("@/lib/platform/local-pg-query");
      const query = createLocalPgQuery(url);
      await query(`SELECT 1`);
      return { query, branch: "local-isolated" };
    }
    const query = createNeonQuery(databaseConnectionString(url));
    const found = await query<{ branch: string | null }>(`SELECT current_setting('neon.branch_id', true) AS branch`);
    return { query, branch: found[0]?.branch ?? "" };
  } catch {
    return null;
  }
}

export async function saveEmailQuote(input: {
  env: object;
  job: BillingJob;
  business: BillingBusiness;
  jobId: string;
  quote: EmailQuote;
  address?: string;
  customer?: string;
  query: Query | null;
  branchId: string;
}): Promise<{ saved: boolean; reason: string }> {
  if (!isShadowEligible({ job: input.job, env: input.env, branchId: input.branchId }).ok) {
    return { saved: false, reason: "off" };
  }
  const saved = await recordBillingShadow({
    kind: "quote",
    business: input.business,
    jobId: input.jobId,
    job: input.job,
    env: input.env,
    pricingType: "one",
    customerName: input.customer ?? "",
    propertyAddress: input.address ?? "",
    sections: { source: "email", scope: input.quote.scope, lines: input.quote.lines, amount: input.quote.amount, emailText: input.quote.text },
    makeHookUsed: false,
    note: "email",
  }, input.query, input.branchId);
  return { saved: saved.recorded, reason: saved.reason };
}

export async function acceptQuote(input: { env: object; job: BillingJob; jobId: string; query: Query | null; branchId: string; detail?: Record<string, string>; number?: string }): Promise<{ accepted: boolean; reason: string; message?: string }> {
  if (!isShadowEligible({ job: input.job, env: input.env, branchId: input.branchId }).ok) return { accepted: false, reason: "off", message: "Quote accept is off. Nothing was changed." };
  if (!input.query) return { accepted: false, reason: "The test database is not connected. This is a preview only.", message: "The test database is not connected. This is a preview only." };
  try {
    const wanted = (input.number ?? "").trim();
    const found = await input.query<{ id: string }>(
      `SELECT id::text AS id FROM platform.billing_docs WHERE replace(job_id, '-', '') = replace($1, '-', '') AND kind = 'quote' AND ($2 = '' OR number = $2 OR note = $2) ORDER BY created_at DESC LIMIT 1`,
      [input.jobId, wanted],
    );
    const id = found[0]?.id;
    if (!id) return { accepted: false, reason: "no quote", message: "This quote is not saved on the job, so it was not marked accepted." };
    const existing = await input.query<{ id: string }>(
      `SELECT id::text AS id FROM platform.billing_events WHERE doc_id = $1::uuid AND action = 'accepted' LIMIT 1`,
      [id],
    );
    if (existing[0]?.id) return { accepted: true, reason: "already accepted" };
    await input.query(
      `INSERT INTO platform.billing_events (doc_id, actor, action, detail) VALUES ($1::uuid, 'billing-shadow', 'accepted', $2::jsonb)`,
      [id, JSON.stringify(input.detail ?? {})],
    );
    return { accepted: true, reason: "accepted" };
  } catch {
    return { accepted: false, reason: "billing tables not installed", message: "The quote record could not be saved." };
  }
}

/** Marks the latest quote from a Bricks + Agent acceptance email. Undo removes only that event. */
export async function acceptFromBricks(input: { env: object; job: BillingJob; jobId: string; emailId: string; at: string; query: Query | null; branchId: string }): Promise<{ accepted: boolean; reason: string }> {
  if (!isShadowEligible({ job: input.job, env: input.env, branchId: input.branchId }).ok) return { accepted: false, reason: "off" };
  if (!input.query) return { accepted: false, reason: "The test database is not connected. This is a preview only." };
  const emailId = input.emailId.slice(0, 200);
  try {
    const undone = await input.query<{ id: string }>(
      `SELECT id::text AS id FROM platform.billing_events WHERE action = 'bricks-undo' AND detail->>'emailId' = $1 LIMIT 1`,
      [emailId],
    );
    if (undone[0]?.id) return { accepted: false, reason: "undone" };
  } catch {
    return { accepted: false, reason: "billing tables not installed" };
  }
  return acceptQuote({
    ...input,
    detail: { source: "bricks-agent", emailId, at: input.at },
  });
}

/** The last TEST invoice number, when no invoice row stored it. A failed create can use it again. */
export async function reusableShadowInvoiceNumber(query: Query): Promise<string> {
  try {
    const seq = await query<{ next: number | string | null }>(
      `SELECT next FROM platform.billing_sequences_shadow WHERE key = 'inv'`,
    );
    const next = Number(seq[0]?.next);
    if (!Number.isFinite(next) || next <= 1) return "";
    const last = `TEST_INV_S${String(next - 1).padStart(3, "0")}`;
    const used = await query<{ number: string | null }>(
      `SELECT number FROM platform.billing_docs WHERE kind = 'invoice' AND number = $1 LIMIT 1`,
      [last],
    );
    return used[0]?.number ? "" : last;
  } catch {
    return "";
  }
}

/** The next shadow number. This does not read EMB_Q_, EMP_Q_, EMB_INV_, or EMP_INV_. */
export async function allocateShadowNumber(query: Query, kind: "quote" | "invoice" | "credit", floor = 0): Promise<string | null> {
  const key = kind === "quote" ? "quote" : kind === "credit" ? "credit" : "inv";
  const prefix = kind === "quote" ? "TEST_Q_S" : kind === "credit" ? "TEST_CN_S" : "TEST_INV_S";
  try {
    await query(
      `INSERT INTO platform.billing_sequences_shadow (key, next) VALUES ($1, 1) ON CONFLICT (key) DO UPDATE SET next = platform.billing_sequences_shadow.next`,
      [key],
    );
    const allocated = await query<{ allocated: number | string }>(
      `UPDATE platform.billing_sequences_shadow SET next = next + 1 WHERE key = $1 RETURNING next - 1 AS allocated`,
      [key],
    );
    const value = Number(allocated[0]?.allocated);
    if (!Number.isFinite(value)) return null;
    const lowest = Math.max(0, Math.floor(floor));
    let issued = value;
    if (issued <= lowest) {
      issued = lowest + 1;
      await query(`UPDATE platform.billing_sequences_shadow SET next = $2 WHERE key = $1`, [key, issued + 1]);
    }
    return `${prefix}${String(issued).padStart(3, "0")}`;
  } catch {
    return null;
  }
}

export type SimpleQuoteRow = {
  id: string;
  number: string;
  status: string;
  description: string;
  amountEx: string;
  amountInc: string;
  emailText: string;
  pdfUrl: string;
  createdAt: string;
};

export type QuoteShadowLink = { number: string; status: string; pdfUrl: string };

/** Status and PDF link for every saved quote on the job. The job page and billing shadow both use this status. */
export async function listQuoteShadowLinks(query: Query, jobId: string, business?: BillingBusiness): Promise<QuoteShadowLink[]> {
  const rows = await query<{ number: string | null; note: string | null; sections: unknown; status: string; accepted: boolean | string | null; sent: boolean | string | null }>(
    `SELECT d.number, d.note, d.sections, d.status,
      EXISTS (SELECT 1 FROM platform.billing_events e WHERE e.doc_id = d.id AND e.action = 'accepted') AS accepted,
      EXISTS (SELECT 1 FROM platform.billing_events e WHERE e.doc_id = d.id AND e.action = 'sent') AS sent
     FROM platform.billing_docs d
     WHERE replace(d.job_id,'-','')=replace($1,'-','') AND d.kind = 'quote'${business ? ' AND d.business = $2' : ''}
     ORDER BY d.created_at DESC`,
    business?[jobId,business]:[jobId],
  );
  return rows.flatMap((row) => {
    const sections = row.sections && typeof row.sections === "object" ? row.sections as { pdfUrl?: unknown } : {};
    const shown = shadowDisplay({
      number: row.number ?? "",
      note: row.note ?? "",
      status: row.status,
      accepted: row.accepted === true || row.accepted === "t" || row.accepted === "true",
      sent: row.sent === true || row.sent === "t" || row.sent === "true",
    });
    if (!shown.number) return [];
    return [{ number: shown.number, status: shown.status, pdfUrl: sectionText(sections.pdfUrl) }];
  });
}

/** Saves Pat's email quote on the test branch. Notion and the real counter are not touched. */
export async function saveSimpleQuote(input: {
  env: object;
  job: BillingJob;
  business: "emoro" | "emporo";
  jobId: string;
  address: string;
  customer: string;
  description: string;
  amountEx: string;
  amountInc: string;
  emailText: string;
  issueDate: string;
  query: Query | null;
  branchId: string;
}): Promise<{ saved: boolean; number: string; reason: string }> {
  if (!isShadowEligible({ job: input.job, env: input.env, branchId: input.branchId }).ok) return { saved: false, number: "", reason: "off" };
  if (!input.query) return { saved: false, number: "", reason: "The test database is not connected. This is a preview only." };
  const number = await allocateShadowNumber(input.query, "quote");
  if (!number) return { saved: false, number: "", reason: "no sequence" };
  const money = quoteMoneyFields(input.amountEx);
  const saved = await recordBillingShadow({
    kind: "quote",
    business: input.business,
    jobId: input.jobId,
    job: input.job,
    env: input.env,
    pricingType: "one",
    customerName: input.customer,
    propertyAddress: input.address,
    sections: {
      source: "simple",
      description: input.description,
      amountEx: money?.ex ?? input.amountEx,
      amountInc: money?.inc ?? input.amountInc,
      emailText: input.emailText,
    },
    issueDate: input.issueDate,
    makeHookUsed: false,
    note: number,
    number,
    createdBy: "simple-quote",
  }, input.query, input.branchId);
  return { saved: saved.recorded, number, reason: saved.reason };
}

function simpleText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function sectionText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** The PDF link already saved on a quote. Amounts are read from the Doc, not from here. */
export async function readQuoteAmounts(query: Query, jobId: string, quoteId: string): Promise<{ pdfUrl: string } | null> {
  const wanted = quoteId.trim();
  const found = await query<{ sections: unknown }>(
    `SELECT sections FROM platform.billing_docs WHERE job_id = $1 AND kind = 'quote' AND ($2 = '' OR number = $2 OR note = $2) ORDER BY created_at DESC LIMIT 1`,
    [jobId, wanted],
  );
  const sections = found[0]?.sections;
  if (!sections || typeof sections !== "object") return null;
  const row = sections as { pdfUrl?: unknown };
  return { pdfUrl: sectionText(row.pdfUrl) };
}

type QuoteFigures = { scope: string; amountEx: string; amountInc: string; depositInc: string; finalInc: string; pdfId?: string; pdfUrl?: string; preserveAmounts?: boolean };

/** Copies figures read from the Doc onto the saved record. Notes and other sentences stay as stored. */
export function quoteRecordSections(existing: Record<string, unknown>, figures: QuoteFigures): Record<string, unknown> {
  const pdfUrl = figures.pdfUrl || (typeof existing.pdfUrl === "string" ? existing.pdfUrl : "");
  return {
    ...existing,
    scope: figures.scope,
    description: figures.scope,
    ...(figures.preserveAmounts ? {} : {
      amountEx: figures.amountEx,
      amountInc: figures.amountInc,
      depositInc: figures.depositInc,
      finalInc: figures.finalInc,
    }),
    ...(figures.pdfId ? { pdfId: figures.pdfId, pdfUrl } : pdfUrl ? { pdfUrl } : {}),
  };
}

/** Writes amounts and scope read from the Google Doc onto the saved quote. It does not allocate a number or edit the Doc. */
export async function refreshQuoteRecord(input: { query: Query; jobId: string; quoteId: string; figures: QuoteFigures }): Promise<{ updated: boolean; number: string; pdfUrl: string }> {
  const wanted = input.quoteId.trim();
  const found = await input.query<{ id: string; number: string | null; note: string | null; sections: unknown }>(
    `SELECT id::text AS id, number, note, sections FROM platform.billing_docs WHERE replace(job_id, '-', '') = replace($1, '-', '') AND kind = 'quote' AND ($2 = '' OR number = $2 OR note = $2) ORDER BY created_at DESC LIMIT 1`,
    [input.jobId, wanted],
  );
  const row = found[0];
  if (!row?.id) return { updated: false, number: wanted, pdfUrl: "" };
  const existing = row.sections && typeof row.sections === "object" && !Array.isArray(row.sections) ? row.sections as Record<string, unknown> : {};
  const sections = quoteRecordSections(existing, input.figures);
  const pdfUrl = typeof sections.pdfUrl === "string" ? sections.pdfUrl : "";
  await input.query(`UPDATE platform.billing_docs SET sections = $2::jsonb WHERE id = $1::uuid`, [row.id, JSON.stringify(sections)]);
  return { updated: true, number: (row.number ?? row.note ?? wanted).trim(), pdfUrl };
}

/** Saves a Notion quote onto the job when Update finds no copy. Accept can then see it. The number is kept. */
export async function fileQuoteFromDoc(input: {
  query: Query;
  business: "emoro" | "emporo";
  jobId: string;
  quoteId: string;
  figures: QuoteFigures;
  testJob: boolean;
}): Promise<{ updated: boolean; created: boolean; number: string; pdfUrl: string }> {
  const refreshed = await refreshQuoteRecord({ query: input.query, jobId: input.jobId, quoteId: input.quoteId, figures: input.figures });
  if (refreshed.updated) return { ...refreshed, created: false };
  const number = input.quoteId.trim();
  if (!number) return { updated: false, created: false, number: "", pdfUrl: "" };
  const sections = quoteRecordSections({}, input.figures);
  const stored = { ...sections, source: "formal" };
  try {
    await input.query(
      `INSERT INTO platform.billing_docs (
         kind, business, job_id, is_test, shadow, number, suffix, revision, status,
         make_hook_used, created_by, note, sections
       ) VALUES ('quote', $1, $2, $3, true, $4, '', 1, 'draft', false, 'quote-refresh', $4, $5::jsonb)`,
      [input.business, input.jobId, input.testJob, number, JSON.stringify(stored)],
    );
  } catch {
    return { updated: false, created: false, number, pdfUrl: "" };
  }
  const pdfUrl = typeof sections.pdfUrl === "string" ? sections.pdfUrl : "";
  return { updated: true, created: true, number, pdfUrl };
}

/** Email quotes saved on this job. Formal Notion quotes are not included. */
export async function listSimpleQuotes(query: Query, jobId: string, business?: BillingBusiness): Promise<SimpleQuoteRow[]> {
  const rows = await query<{ id: string; number: string | null; note: string | null; sections: unknown; created_at: string | Date; status: string; accepted: boolean | string | null; sent: boolean | string | null }>(
    `SELECT d.id::text AS id, d.number, d.note, d.sections, d.created_at, d.status,
      EXISTS (SELECT 1 FROM platform.billing_events e WHERE e.doc_id = d.id AND e.action = 'accepted') AS accepted,
      EXISTS (SELECT 1 FROM platform.billing_events e WHERE e.doc_id = d.id AND e.action = 'sent') AS sent
     FROM platform.billing_docs d
     WHERE replace(d.job_id,'-','')=replace($1,'-','') AND d.kind = 'quote'${business ? ' AND d.business = $2' : ''}
     ORDER BY d.created_at DESC`,
    business?[jobId,business]:[jobId],
  );
  return rows.flatMap((row) => {
    const sections = row.sections && typeof row.sections === "object" ? row.sections as { source?: unknown; description?: unknown; amountEx?: unknown; amountInc?: unknown; emailText?: unknown; pdfUrl?: unknown } : {};
    if (sections.source !== "simple") return [];
    const shown = shadowDisplay({
      number: row.number ?? "",
      note: row.note ?? "",
      status: row.status,
      accepted: row.accepted === true || row.accepted === "t" || row.accepted === "true",
      sent: row.sent === true || row.sent === "t" || row.sent === "true",
    });
    return [{
      id: row.id,
      number: shown.number,
      status: shown.status,
      description: simpleText(sections.description),
      amountEx: simpleText(sections.amountEx),
      amountInc: simpleText(sections.amountInc),
      emailText: simpleText(sections.emailText),
      pdfUrl: simpleText(sections.pdfUrl),
      createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
    }];
  });
}

/** Marks one shadow quote sent and fills a blank TEST_Q_S number. Notion and the real counter are not touched. */
export async function markShadowQuoteSent(input: { env: object; job: BillingJob; jobId: string; query: Query | null; branchId: string; number?: string }): Promise<{ updated: boolean; number: string; reason: string }> {
  if (!isShadowEligible({ job: input.job, env: input.env, branchId: input.branchId }).ok) return { updated: false, number: "", reason: "off" };
  if (!input.query) return { updated: false, number: "", reason: "The test database is not connected. This is a preview only." };
  try {
    const wanted = (input.number ?? "").trim();
    const found = await input.query<{ id: string; number: string | null; note: string | null }>(
      `SELECT id::text AS id, number, note FROM platform.billing_docs WHERE job_id = $1 AND kind = 'quote' AND ($2 = '' OR number = $2 OR note = $2) ORDER BY created_at DESC LIMIT 1`,
      [input.jobId, wanted],
    );
    const row = found[0];
    if (!row?.id) return { updated: false, number: "", reason: "no quote" };
    let number = (row.number ?? "").trim();
    const noted = (row.note ?? "").trim();
    if (!number && /^TEST_Q_S\d+$/.test(noted)) number = noted;
    if (!number) {
      const allocated = await allocateShadowNumber(input.query, "quote");
      if (!allocated) return { updated: false, number: "", reason: "no sequence" };
      number = allocated;
    }
    if (number !== (row.number ?? "").trim()) {
      await input.query(`UPDATE platform.billing_docs SET number = $2 WHERE id = $1::uuid`, [row.id, number]);
    }
    await input.query(
      `INSERT INTO platform.billing_events (doc_id, actor, action, detail) VALUES ($1::uuid, 'billing-shadow', 'sent', $2::jsonb)`,
      [row.id, JSON.stringify({ number })],
    );
    return { updated: true, number, reason: "sent" };
  } catch {
    return { updated: false, number: "", reason: "billing tables not installed" };
  }
}

/** Removes a phone or text acceptance. A Bricks + Agent acceptance is left for its own Undo. */
export async function undoManualAcceptance(input: { env: object; job: BillingJob; jobId: string; query: Query | null; branchId: string; number?: string }): Promise<{ undone: boolean; reason: string }> {
  if (!isShadowEligible({ job: input.job, env: input.env, branchId: input.branchId }).ok) return { undone: false, reason: "off" };
  if (!input.query) return { undone: false, reason: "The test database is not connected. This is a preview only." };
  try {
    const wanted = (input.number ?? "").trim();
    const found = await input.query<{ id: string }>(
      `SELECT id::text AS id FROM platform.billing_docs WHERE job_id = $1 AND kind = 'quote' AND ($2 = '' OR number = $2 OR note = $2) ORDER BY created_at DESC LIMIT 1`,
      [input.jobId, wanted],
    );
    const id = found[0]?.id;
    if (!id) return { undone: false, reason: "no quote" };
    await input.query(
      `DELETE FROM platform.billing_events WHERE doc_id = $1::uuid AND action = 'accepted' AND coalesce(detail->>'source', '') <> 'bricks-agent'`,
      [id],
    );
    return { undone: true, reason: "undone" };
  } catch {
    return { undone: false, reason: "billing tables not installed" };
  }
}

export async function undoBricksAcceptance(input: { env: object; job: BillingJob; jobId: string; query: Query | null; branchId: string }): Promise<{ undone: boolean; reason: string }> {
  if (!isShadowEligible({ job: input.job, env: input.env, branchId: input.branchId }).ok) return { undone: false, reason: "off" };
  if (!input.query) return { undone: false, reason: "The test database is not connected. This is a preview only." };
  try {
    const found = await input.query<{ id: string }>(
      `SELECT id::text AS id FROM platform.billing_docs WHERE job_id = $1 AND kind = 'quote' ORDER BY created_at DESC LIMIT 1`,
      [input.jobId],
    );
    const id = found[0]?.id;
    if (!id) return { undone: false, reason: "no quote" };
    const marked = await input.query<{ email_id: string | null }>(
      `SELECT detail->>'emailId' AS email_id FROM platform.billing_events WHERE doc_id = $1::uuid AND action = 'accepted' AND detail->>'source' = 'bricks-agent' LIMIT 1`,
      [id],
    );
    await input.query(
      `DELETE FROM platform.billing_events WHERE doc_id = $1::uuid AND action = 'accepted' AND detail->>'source' = 'bricks-agent'`,
      [id],
    );
    await input.query(
      `INSERT INTO platform.billing_events (doc_id, actor, action, detail) VALUES ($1::uuid, 'billing-shadow', 'bricks-undo', $2::jsonb)`,
      [id, JSON.stringify({ emailId: marked[0]?.email_id ?? "", at: new Date().toISOString() })],
    );
    return { undone: true, reason: "undone" };
  } catch {
    return { undone: false, reason: "billing tables not installed" };
  }
}

export async function saveBricksJob(input: {
  env: object;
  job: BillingJob;
  jobId: string;
  jobNumber: string;
  reference: string;
  tradeUrl: string;
  threadId: string;
  query: Query | null;
  branchId: string;
}): Promise<{ saved: boolean }> {
  if (!isShadowEligible({ job: input.job, env: input.env, branchId: input.branchId }).ok || !input.query) return { saved: false };
  try {
    await input.query(
      `INSERT INTO platform.billing_agency_jobs (job_id, agency_job_number, reference_number, trade_url, thread_id)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (job_id) DO UPDATE SET
         agency_job_number = CASE WHEN EXCLUDED.agency_job_number <> '' THEN EXCLUDED.agency_job_number ELSE platform.billing_agency_jobs.agency_job_number END,
         reference_number = CASE WHEN EXCLUDED.reference_number <> '' THEN EXCLUDED.reference_number ELSE platform.billing_agency_jobs.reference_number END,
         trade_url = CASE WHEN EXCLUDED.trade_url <> '' THEN EXCLUDED.trade_url ELSE platform.billing_agency_jobs.trade_url END,
         thread_id = CASE WHEN EXCLUDED.thread_id <> '' THEN EXCLUDED.thread_id ELSE platform.billing_agency_jobs.thread_id END,
         updated_at = now()`,
      [input.jobId, input.jobNumber, input.reference, input.tradeUrl, input.threadId],
    );
    return { saved: true };
  } catch {
    return { saved: false };
  }
}

export async function quoteAcceptance(query: Query, jobId: string): Promise<{ quoteCount: number; accepted: boolean; quote: EmailQuote | null }> {
  const rows = await query<{ id: string; sections: unknown; accepted: boolean }>(
    `SELECT d.id::text AS id, d.sections, EXISTS (SELECT 1 FROM platform.billing_events e WHERE e.doc_id = d.id AND e.action = 'accepted') AS accepted
     FROM platform.billing_docs d WHERE replace(d.job_id, '-', '') = replace($1, '-', '') AND d.kind = 'quote' ORDER BY d.created_at DESC`,
    [jobId],
  );
  const acceptedRow = rows.find((row) => row.accepted === true) ?? null;
  const latest = acceptedRow ?? rows[0];
  return {
    quoteCount: rows.length,
    accepted: Boolean(acceptedRow),
    quote: latest ? quoteFromSections(latest.sections) : null,
  };
}

function quoteFromSections(value: unknown): EmailQuote | null {
  if (!value || typeof value !== "object") return null;
  const row = value as { scope?: unknown; serviceOverview?: unknown; lines?: unknown; workItems?: unknown; amount?: unknown; emailText?: unknown };
  const lines = Array.isArray(row.lines)
    ? row.lines.flatMap(lineOf)
    : Array.isArray(row.workItems)
      ? row.workItems.flatMap((item) => {
          const task = item && typeof item === "object" ? (item as { title?: unknown }) : {};
          return typeof task.title === "string" && task.title ? [{ label: task.title, amount: "" }] : [];
        })
      : [];
  const scope = typeof row.scope === "string" ? row.scope : typeof row.serviceOverview === "string" ? row.serviceOverview : typeof (row as { description?: unknown }).description === "string" ? (row as { description: string }).description : "";
  const amount = typeof row.amount === "string" ? row.amount : typeof (row as { amountEx?: unknown }).amountEx === "string" ? (row as { amountEx: string }).amountEx : "";
  if (!scope && lines.length === 0 && !amount) return null;
  return { scope, lines, amount, text: typeof row.emailText === "string" ? row.emailText : scope };
}

function lineOf(item: unknown): { label: string; amount: string }[] {
  const line = item && typeof item === "object" ? (item as { label?: unknown; amount?: unknown }) : {};
  return typeof line.label === "string" && line.label ? [{ label: line.label, amount: typeof line.amount === "string" ? line.amount : "" }] : [];
}
