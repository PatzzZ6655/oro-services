import { neon } from "@neondatabase/serverless";
import { databaseConnectionString } from "@/lib/jobs/connection";
import type { Query } from "@/lib/jobs/queries";
import { platformDatabaseDecision } from "@/lib/platform/automations/types";
import { isShadowEligible } from "@/lib/platform/billing/gate";
import { recordBillingShadow } from "@/lib/platform/billing/record";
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

export async function acceptQuote(input: { env: object; job: BillingJob; jobId: string; query: Query | null; branchId: string }): Promise<{ accepted: boolean; reason: string }> {
  if (!isShadowEligible({ job: input.job, env: input.env, branchId: input.branchId }).ok) return { accepted: false, reason: "off" };
  if (!input.query) return { accepted: false, reason: "The test database is not connected. This is a preview only." };
  try {
    const found = await input.query<{ id: string }>(
      `SELECT id::text AS id FROM platform.billing_docs WHERE job_id = $1 AND kind = 'quote' ORDER BY created_at DESC LIMIT 1`,
      [input.jobId],
    );
    const id = found[0]?.id;
    if (!id) return { accepted: false, reason: "no quote" };
    const existing = await input.query<{ id: string }>(
      `SELECT id::text AS id FROM platform.billing_events WHERE doc_id = $1::uuid AND action = 'accepted' LIMIT 1`,
      [id],
    );
    if (existing[0]?.id) return { accepted: true, reason: "already accepted" };
    await input.query(
      `INSERT INTO platform.billing_events (doc_id, actor, action, detail) VALUES ($1::uuid, 'billing-shadow', 'accepted', '{}'::jsonb)`,
      [id],
    );
    return { accepted: true, reason: "accepted" };
  } catch {
    return { accepted: false, reason: "billing tables not installed" };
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
  const scope = typeof row.scope === "string" ? row.scope : typeof row.serviceOverview === "string" ? row.serviceOverview : "";
  if (!scope && lines.length === 0) return null;
  return { scope, lines, amount: typeof row.amount === "string" ? row.amount : "", text: typeof row.emailText === "string" ? row.emailText : scope };
}

function lineOf(item: unknown): { label: string; amount: string }[] {
  const line = item && typeof item === "object" ? (item as { label?: unknown; amount?: unknown }) : {};
  return typeof line.label === "string" && line.label ? [{ label: line.label, amount: typeof line.amount === "string" ? line.amount : "" }] : [];
}
