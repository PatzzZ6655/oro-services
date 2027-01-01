import {runtimeSchemaVerified} from "@/lib/platform/parallel/schema-ready";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { automations } from "@/lib/platform/automations/catalog";
import { assertShadowBranch } from "@/lib/platform/automations/types";

export async function applyAutomationSchema(query: Query, sql?: string): Promise<void> {
  if(await runtimeSchemaVerified(query,"automations"))return;
  const source = sql ?? readFileSync(join(process.cwd(), "db/migrations/005_platform_automations.sql"), "utf8");
  const fields = readFileSync(join(process.cwd(), "db/migrations/006_platform_shadow_fields.sql"), "utf8");
  const schedule = readFileSync(join(process.cwd(), "db/migrations/007_platform_schedule_fields.sql"), "utf8");
  for (const statement of [...sqlStatements(source), ...sqlStatements(fields), ...sqlStatements(schedule)]) await query(statement);
}

export async function saveShadowRun(query: Query, branchId: string, run: { id: string; automationId: string; inputs: string; actions: string; payloads: string; errors: string; compareReport: string }): Promise<void> {
  assertShadowBranch(branchId);
  for (const card of automations) {
    await query(
      `INSERT INTO platform.automations (id, name, make_scenario_id, schedule, hook_prefix, definition)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, make_scenario_id = EXCLUDED.make_scenario_id, schedule = EXCLUDED.schedule, hook_prefix = EXCLUDED.hook_prefix, definition = EXCLUDED.definition`,
      [card.id, card.name, card.makeScenarioId, card.schedule, card.hookPrefix, card.mapping.join("\n")],
    );
  }
  await query(
    `INSERT INTO platform.automation_runs (id, automation_id, mode, inputs, actions, payloads, errors, compare_report)
     VALUES ($1, $2, 'shadow', $3, $4, $5, $6, $7)`,
    [run.id, run.automationId, run.inputs, run.actions, run.payloads, run.errors, run.compareReport],
  );
}

/** The branch id comes from current_setting('neon.branch_id'), not from the connection URL. */
export function rememberedBranch(branchId: string | null): string {
  return typeof branchId === "string" ? branchId.trim() : "";
}
