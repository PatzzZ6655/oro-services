import { neon } from "@neondatabase/serverless";
import { databaseConnectionString } from "@/lib/jobs/connection";
import type { Query } from "@/lib/jobs/queries";
import { platformDatabaseDecision } from "@/lib/platform/automations/types";
import { billingShadowEnabled, isBillingTestJob, isShadowEligible } from "@/lib/platform/billing/gate";
import { logBillingShadow } from "@/lib/platform/billing/log";
import { recordBillingShadow, type BillingShadowInput } from "@/lib/platform/billing/record";
import type { BillingJob } from "@/lib/platform/billing/types";

async function openShadowQuery(): Promise<{ query: Query; branch: string } | null> {
  const url = process.env.PLATFORM_DATABASE_URL?.trim() ?? "";
  if (platformDatabaseDecision(url) !== "check") return null;
  const sql = neon(databaseConnectionString(url));
  const query: Query = async (text, params = []) => (await sql.query(text, params)) as never[];
  const found = await query<{ branch: string | null }>(`SELECT current_setting('neon.branch_id', true) AS branch`);
  return { query, branch: found[0]?.branch ?? "" };
}

export async function runBillingTee(input: {
  env: object;
  job: BillingJob;
  branchId?: string;
  query?: Query | null;
  open?: () => Promise<{ query: Query; branch: string } | null>;
  doc: Omit<BillingShadowInput, "job" | "env">;
}): Promise<void> {
  try {
    if (!billingShadowEnabled(input.env) || !isBillingTestJob(input.job)) return;
    const opened = input.query
      ? { query: input.query, branch: input.branchId ?? "" }
      : await (input.open ?? openShadowQuery)();
    if (!opened?.query) return;
    if (!isShadowEligible({ job: input.job, env: input.env, branchId: opened.branch }).ok) return;
    await recordBillingShadow({ ...input.doc, job: input.job, env: input.env }, opened.query, opened.branch);
  } catch (error) {
    logBillingShadow(error);
  }
}
