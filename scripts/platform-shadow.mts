/**
 * Apply the shadow automation tables and store one dry run.
 * Refuses every database except Neon branch br-soft-paper-a7pdzxfd.
 * Does not call Make, Notion, or Google.
 */
import pg from "pg";
import { databaseConnectionString } from "@/lib/jobs/connection";
import { sampleReport } from "@/lib/platform/automations/sample";
import { applyAutomationSchema, rememberedBranch, saveShadowRun } from "@/lib/platform/automations/store";
import { assertShadowBranch, productionBranchId } from "@/lib/platform/automations/types";
import type { Query } from "@/lib/jobs/queries";

const url = process.env.PLATFORM_DATABASE_URL ?? "";
if (!url.trim()) {
  console.error("PLATFORM_DATABASE_URL is not set. Point it at the platform test branch only.");
  process.exit(1);
}
if (url.includes(productionBranchId)) {
  console.error("Refusing the production Neon branch.");
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: databaseConnectionString(url), max: 1 });
const query: Query = async (text, params = []) => (await pool.query(text, params)).rows as never[];

try {
  const rows = await query<{ branch: string | null }>(`SELECT current_setting('neon.branch_id', true) AS branch`);
  const branch = rememberedBranch(rows[0]?.branch ?? null, url);
  assertShadowBranch(branch);
  await applyAutomationSchema(query);
  const report = sampleReport();
  await saveShadowRun(query, branch, {
    id: crypto.randomUUID(),
    automationId: "invoice-overdue-reminder",
    inputs: "sample",
    actions: JSON.stringify(report.results.map((row) => row.actions.map((action) => action.type))),
    payloads: JSON.stringify(report.results.flatMap((row) => row.actions.map((action) => action.payload))),
    errors: "[]",
    compareReport: JSON.stringify(report.compare),
  });
  const mismatches = report.compare.filter((row) => !row.match);
  console.log(`Shadow sample stored. Matches ${report.compare.length - mismatches.length}, mismatches ${mismatches.length}.`);
} catch (error) {
  const message = error instanceof Error ? error.message : "The shadow run failed.";
  console.error(/postgres:\/\//.test(message) ? "The test database could not be reached." : message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
