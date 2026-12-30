import { neonOnlyOn } from "@/lib/platform/cutover/flags";
import { neon } from "@neondatabase/serverless";
import { connection } from "next/server";
import { currentUser } from "@/lib/auth/current";
import { databaseConnectionString } from "@/lib/jobs/connection";
import { productionBranchId } from "@/lib/platform/automations/types";
import { recordShadowInvoice, type ShadowRow } from "@/lib/platform/invoices/shadow-record";
import type { Query } from "@/lib/jobs/queries";

export async function POST(request: Request) {
  await connection();
  const user = await currentUser();
  if (!user) return Response.json({ recorded: false, reason: "Sign in first." }, { status: 401 });
  if (neonOnlyOn()) return Response.json({ recorded: false, reason: "This old invoice preview is read-only. Use Tax Invoices." }, { status: 410 });
  const body = (await request.json().catch(() => null)) as Partial<ShadowRow> | null;
  if (!body?.number || !body.business || !body.amount || !body.kind || !body.jobId) {
    return Response.json({ recorded: false, reason: "The preview is missing a number." }, { status: 400 });
  }
  const row: ShadowRow = {
    number: body.number,
    revision: Number(body.revision) || 1,
    business: body.business,
    amount: body.amount,
    reason: body.reason || "Issue",
    kind: body.kind,
    jobId: body.jobId,
    who: user.email,
    what: body.what || "issue",
  };
  const url = process.env.PLATFORM_DATABASE_URL?.trim() ?? "";
  if (!url) return Response.json(await recordShadowInvoice(row, null, ""));
  if (url.includes(productionBranchId)) {
    return Response.json(await recordShadowInvoice(row, async () => [], productionBranchId));
  }
  try {
    const sql = neon(databaseConnectionString(url));
    const query: Query = async (text, params = []) => (await sql.query(text, params)) as never[];
    const found = await query<{ branch: string | null }>(`SELECT current_setting('neon.branch_id', true) AS branch`);
    const result = await recordShadowInvoice(row, query, found[0]?.branch ?? "");
    return Response.json(result);
  } catch {
    return Response.json({ recorded: false, reason: "The test database did not save this preview." });
  }
}
