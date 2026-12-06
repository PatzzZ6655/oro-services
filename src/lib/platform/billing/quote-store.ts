import { neon } from "@neondatabase/serverless";
import { databaseConnectionString } from "@/lib/jobs/connection";
import type { Query } from "@/lib/jobs/queries";
import { platformDatabaseDecision } from "@/lib/platform/automations/types";
import { isShadowEligible } from "@/lib/platform/billing/gate";
import { deriveMoney } from "@/lib/platform/invoices/tokens";
import { quoteMoneyFields, quotePriceLine, replaceDerivedTotals } from "@/lib/platform/billing/money";
import { recordBillingShadow } from "@/lib/platform/billing/record";
import { shadowDisplay } from "@/lib/platform/billing/list";
import type { BillingBusiness, BillingJob } from "@/lib/platform/billing/types";
import type { EmailQuote } from "@/lib/platform/billing/quote-flow";

export async function openBillingQuery(): Promise<{ query: Query; branch: string } | null> {
  const url = process.env.PLATFORM_DATABASE_URL?.trim() ?? "";
  if (platformDatabaseDecision(url) !== "check") return null;
  try {
    const sql = neon(databaseConnectionString(url));
    const query: Query = async (text, params = []) => (await sql.query(text, params)) as never[];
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

export async function acceptQuote(input: { env: object; job: BillingJob; jobId: string; query: Query | null; branchId: string; detail?: Record<string, string>; number?: string }): Promise<{ accepted: boolean; reason: string }> {
  if (!isShadowEligible({ job: input.job, env: input.env, branchId: input.branchId }).ok) return { accepted: false, reason: "off" };
  if (!input.query) return { accepted: false, reason: "The test database is not connected. This is a preview only." };
  try {
    const wanted = (input.number ?? "").trim();
    const found = await input.query<{ id: string }>(
      `SELECT id::text AS id FROM platform.billing_docs WHERE job_id = $1 AND kind = 'quote' AND ($2 = '' OR number = $2 OR note = $2) ORDER BY created_at DESC LIMIT 1`,
      [input.jobId, wanted],
    );
    const id = found[0]?.id;
    if (!id) return { accepted: false, reason: "no quote" };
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
    return { accepted: false, reason: "billing tables not installed" };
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

/** The next shadow number. This does not read EMB_Q_, EMP_Q_, EMB_INV_, or EMP_INV_. */
export async function allocateShadowNumber(query: Query, kind: "quote" | "invoice" | "credit"): Promise<string | null> {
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
    return `${prefix}${String(value).padStart(3, "0")}`;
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
export async function listQuoteShadowLinks(query: Query, jobId: string): Promise<QuoteShadowLink[]> {
  const rows = await query<{ number: string | null; note: string | null; sections: unknown; status: string; accepted: boolean | string | null; sent: boolean | string | null }>(
    `SELECT d.number, d.note, d.sections, d.status,
      EXISTS (SELECT 1 FROM platform.billing_events e WHERE e.doc_id = d.id AND e.action = 'accepted') AS accepted,
      EXISTS (SELECT 1 FROM platform.billing_events e WHERE e.doc_id = d.id AND e.action = 'sent') AS sent
     FROM platform.billing_docs d
     WHERE d.job_id = $1 AND d.kind = 'quote'
     ORDER BY d.created_at DESC`,
    [jobId],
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

export type QuoteAmountSnapshot = { amountEx: string; amountInc: string; depositInc: string; finalInc: string; previousAmounts: string[]; pdfUrl: string };

function sectionText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function previousAmounts(sections: { amountEx?: unknown; amountInc?: unknown; notes?: unknown; emailText?: unknown }): string[] {
  const amounts = [sectionText(sections.amountInc)];
  const derived = deriveMoney(sectionText(sections.amountEx).replace(/[$,]/g, "").trim());
  if (derived) amounts.push(derived.inc);
  const notes = Array.isArray(sections.notes) ? sections.notes.filter((item): item is string => typeof item === "string").join("\n") : "";
  const text = `${notes}\n${sectionText(sections.emailText)}`;
  for (const match of text.matchAll(/Total:\s*\$([\d,]+(?:\.\d+)?)\s*including GST/gi)) {
    if (match[1]) amounts.push(match[1]);
  }
  return amounts.map((amount) => amount.trim()).filter(Boolean);
}

/** Amounts saved for one quote. Used to see whether deposit and final are still the old 50% split. */
export async function readQuoteAmounts(query: Query, jobId: string, quoteId: string): Promise<QuoteAmountSnapshot | null> {
  const wanted = quoteId.trim();
  const found = await query<{ sections: unknown }>(
    `SELECT sections FROM platform.billing_docs WHERE job_id = $1 AND kind = 'quote' AND ($2 = '' OR number = $2 OR note = $2) ORDER BY created_at DESC LIMIT 1`,
    [jobId, wanted],
  );
  const sections = found[0]?.sections;
  if (!sections || typeof sections !== "object") return null;
  const row = sections as { amountEx?: unknown; amountInc?: unknown; depositInc?: unknown; finalInc?: unknown; pdfUrl?: unknown; notes?: unknown; emailText?: unknown };
  return {
    amountEx: sectionText(row.amountEx),
    amountInc: sectionText(row.amountInc),
    depositInc: sectionText(row.depositInc),
    finalInc: sectionText(row.finalInc),
    previousAmounts: previousAmounts(row),
    pdfUrl: sectionText(row.pdfUrl),
  };
}

/** Writes amounts and scope read from the Google Doc onto the saved quote. It does not allocate a number. */
export async function refreshQuoteRecord(input: { query: Query; jobId: string; quoteId: string; figures: { scope: string; amountEx: string; amountInc: string; depositInc: string; finalInc: string; pdfId?: string; pdfUrl?: string } }): Promise<{ updated: boolean; number: string; pdfUrl: string }> {
  const wanted = input.quoteId.trim();
  const found = await input.query<{ id: string; number: string | null; note: string | null; sections: unknown }>(
    `SELECT id::text AS id, number, note, sections FROM platform.billing_docs WHERE job_id = $1 AND kind = 'quote' AND ($2 = '' OR number = $2 OR note = $2) ORDER BY created_at DESC LIMIT 1`,
    [input.jobId, wanted],
  );
  const row = found[0];
  if (!row?.id) return { updated: false, number: wanted, pdfUrl: "" };
  const existing = row.sections && typeof row.sections === "object" && !Array.isArray(row.sections) ? row.sections as Record<string, unknown> : {};
  const priceLine = quotePriceLine(input.figures.amountEx);
  const walked = priceLine ? replaceDerivedTotals(existing, priceLine) : existing;
  const base = walked && typeof walked === "object" && !Array.isArray(walked) ? walked as Record<string, unknown> : {};
  const pdfUrl = input.figures.pdfUrl || sectionText(base.pdfUrl);
  await input.query(
    `UPDATE platform.billing_docs SET sections = $2::jsonb WHERE id = $1::uuid`,
    [row.id, JSON.stringify({
      ...base,
      scope: priceLine && typeof input.figures.scope === "string" ? replaceDerivedTotals(input.figures.scope, priceLine) : input.figures.scope,
      description: priceLine && typeof input.figures.scope === "string" ? replaceDerivedTotals(input.figures.scope, priceLine) : input.figures.scope,
      amountEx: input.figures.amountEx,
      amountInc: input.figures.amountInc,
      depositInc: input.figures.depositInc,
      finalInc: input.figures.finalInc,
      ...(input.figures.pdfId ? { pdfId: input.figures.pdfId, pdfUrl } : pdfUrl ? { pdfUrl } : {}),
    })],
  );
  return { updated: true, number: (row.number ?? row.note ?? wanted).trim(), pdfUrl };
}

/** Email quotes saved on this job. Formal Notion quotes are not included. */
export async function listSimpleQuotes(query: Query, jobId: string): Promise<SimpleQuoteRow[]> {
  const rows = await query<{ id: string; number: string | null; note: string | null; sections: unknown; created_at: string | Date; status: string; accepted: boolean | string | null; sent: boolean | string | null }>(
    `SELECT d.id::text AS id, d.number, d.note, d.sections, d.created_at, d.status,
      EXISTS (SELECT 1 FROM platform.billing_events e WHERE e.doc_id = d.id AND e.action = 'accepted') AS accepted,
      EXISTS (SELECT 1 FROM platform.billing_events e WHERE e.doc_id = d.id AND e.action = 'sent') AS sent
     FROM platform.billing_docs d
     WHERE d.job_id = $1 AND d.kind = 'quote'
     ORDER BY d.created_at DESC`,
    [jobId],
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
     FROM platform.billing_docs d WHERE d.job_id = $1 AND d.kind = 'quote' ORDER BY d.created_at DESC`,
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
