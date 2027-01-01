import {runtimeSchemaVerified} from "@/lib/platform/parallel/schema-ready";
import { productionBranchId, testBranchId, assertShadowBranch } from "@/lib/platform/automations/types";
import type { Query } from "@/lib/jobs/queries";

export type ShadowRow = {
  number: string;
  revision: number;
  business: string;
  amount: string;
  reason: string;
  kind: string;
  jobId: string;
  who: string;
  what: string;
};

/** Records one version on the test branch only. An empty URL records nothing. */
export async function recordShadowInvoice(row: ShadowRow, query: Query | null, branchId: string): Promise<{ recorded: boolean; reason: string }> {
  if (!query) return { recorded: false, reason: "The test database is not connected. This is a preview only." };
  if (branchId.includes(productionBranchId)) return { recorded: false, reason: "Refusing the production database." };
  try {
    assertShadowBranch(branchId);
  } catch {
    return { recorded: false, reason: "Shadow runs only use the platform test branch." };
  }
  if (branchId !== testBranchId) return { recorded: false, reason: "Shadow runs only use the platform test branch." };
  if(!await runtimeSchemaVerified(query,"invoiceVersions")){
    await query(`ALTER TABLE platform.invoice_versions ADD COLUMN IF NOT EXISTS job_id text`);
    await query(`ALTER TABLE platform.invoice_versions ADD COLUMN IF NOT EXISTS bas_reported boolean NOT NULL DEFAULT false`);
  }
  await query(
    `INSERT INTO platform.invoice_versions (number, revision, business, amount, reason, kind, job_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (number, revision, kind) DO NOTHING`,
    [row.number, row.revision, row.business, row.amount, row.reason, row.kind, row.jobId],
  );
  await query(
    `INSERT INTO platform.invoice_audit (id, actor, action, reason, at, number)
     VALUES (gen_random_uuid()::text, $1, $2, $3, now(), $4)`,
    [row.who, row.what, row.reason, row.number],
  );
  return { recorded: true, reason: "Saved on the test branch only. Nothing was sent." };
}
