import { connection } from "next/server";
import { neon } from "@neondatabase/serverless";
import { databaseConnectionString } from "@/lib/jobs/connection";
import { compareSchedule } from "@/lib/platform/automations/compare";
import { allowScheduleHook, planScheduleHook, scheduleFromNotionHook, scheduleRecordUrl, scheduleSecretOk } from "@/lib/platform/automations/schedule-hook";
import { rememberedBranch, saveShadowRun } from "@/lib/platform/automations/store";
import { assertShadowBranch } from "@/lib/platform/automations/types";
import { clientAddress } from "@/lib/rate-limit";
import type { Query } from "@/lib/jobs/queries";

export const maxDuration = 30;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

async function recordPlan(pageId: string, actions: ReturnType<typeof planScheduleHook>, compareReport: string): Promise<boolean> {
  const url = process.env.PLATFORM_DATABASE_URL?.trim() ?? "";
  if (!scheduleRecordUrl(url)) return false;
  const sql = neon(databaseConnectionString(url));
  const query: Query = async (text, params = []) => (await sql.query(text, params)) as never[];
  const rows = await query<{ branch: string | null }>(`SELECT current_setting('neon.branch_id', true) AS branch`);
  const branch = rememberedBranch(rows[0]?.branch ?? null);
  assertShadowBranch(branch);
  await saveShadowRun(query, branch, {
    id: crypto.randomUUID(),
    automationId: "schedule-calendar",
    inputs: pageId,
    actions: JSON.stringify(actions.map((action) => action.type)),
    payloads: JSON.stringify(actions.map((action) => ({ type: action.type, summary: action.summary }))),
    errors: "[]",
    compareReport,
  });
  return true;
}

export async function POST(request: Request): Promise<Response> {
  await connection();
  const key = clientAddress(request.headers) || "anonymous";
  if (!allowScheduleHook(key)) return json({ ok: false, message: "Too many schedule hooks." }, 429);
  const expected = process.env.PLATFORM_SCHEDULE_HOOK_SECRET?.trim() ?? "";
  if (expected.length < 16) return json({ ok: false, message: "The schedule hook is not configured." }, 503);
  if (!scheduleSecretOk(request.headers.get("x-oro-schedule-secret") ?? "", expected)) {
    return json({ ok: false, message: "That secret was not accepted." }, 401);
  }
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > 200_000) return json({ ok: false, message: "That request was too large." }, 413);
  const body = await request.json().catch(() => null);
  const parsed = scheduleFromNotionHook(body, request.headers.get("x-oro-business"));
  if (!parsed.ok) return json({ ok: false, message: parsed.message }, 400);
  const actions = planScheduleHook(parsed.row);
  let recorded = false;
  try {
    recorded = await recordPlan(parsed.row.id, actions, JSON.stringify(compareSchedule(parsed.row)));
  } catch {
    recorded = false;
  }
  return json({
    ok: true,
    recorded,
    pageId: parsed.row.id,
    actions: actions.map((action) => ({ type: action.type, summary: action.summary })),
  });
}
