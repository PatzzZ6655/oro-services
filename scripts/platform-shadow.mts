/**
 * Apply the shadow automation tables and store one dry run.
 * Talks to Neon over HTTP so a blocked Postgres port does not stop the run.
 * Refuses every database except Neon branch br-soft-paper-a7pdzxfd.
 * Does not call Make, Notion, or Google.
 */
import { neon } from "@neondatabase/serverless";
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

const sql = neon(databaseConnectionString(url));
const query: Query = async (text, params = []) => (await sql.query(text, params)) as never[];

function safeMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : "The shadow run failed.";
  if (/postgres:\/\/|neon\.tech|password|ep-/i.test(message)) return "The test database could not be reached.";
  return message;
}

try {
  const rows = await query<{ branch: string | null }>(`SELECT current_setting('neon.branch_id', true) AS branch`);
  const branch = rememberedBranch(rows[0]?.branch ?? null);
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
  console.error(safeMessage(error));
  process.exitCode = 1;
}
