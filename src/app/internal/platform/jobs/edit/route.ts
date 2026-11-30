import { neon } from "@neondatabase/serverless";
import { connection } from "next/server";
import { currentUser } from "@/lib/auth/current";
import { databaseConnectionString } from "@/lib/jobs/connection";
import { productionBranchId } from "@/lib/platform/automations/types";
import type { JobFields } from "@/lib/platform/jobs/edit";
import { recordJobEdit } from "@/lib/platform/jobs/shadow-record";
import type { Query } from "@/lib/jobs/queries";
import type { SampleJob } from "@/lib/platform-jobs/sample";

type Body = {
  jobId?: string;
  business?: SampleJob["business"];
  title?: string;
  address?: string;
  priority?: string;
  contactState?: SampleJob["contactState"];
  rework?: boolean;
  scheduledEnd?: string;
  calendarEventId?: string;
  emailThreadId?: string;
  pmEmail?: string;
  what?: string;
  reason?: string;
  before?: string;
  after?: string;
  fields?: JobFields;
};

export async function POST(request: Request) {
  await connection();
  const user = await currentUser();
  if (!user) return Response.json({ recorded: false, reason: "Sign in first." }, { status: 401 });
  const body = (await request.json().catch(() => null)) as Body | null;
  if (!body?.jobId || !body.business || !body.fields || !body.what || !body.reason || !body.before || !body.after) {
    return Response.json({ recorded: false, reason: "The edit needs a reason." }, { status: 400 });
  }
  const url = process.env.PLATFORM_DATABASE_URL?.trim() ?? "";
  const row = {
    jobId: body.jobId,
    business: body.business,
    who: user.email,
    what: body.what,
    reason: body.reason,
    before: body.before,
    after: body.after,
    title: body.title || body.address || "Untitled job",
    address: body.address || "",
    fields: body.fields,
    priority: body.priority || "",
    contactState: body.contactState || "has_contact",
    rework: Boolean(body.rework),
    scheduledEnd: body.scheduledEnd || "",
    calendarEventId: body.calendarEventId || "",
    emailThreadId: body.emailThreadId || "",
    pmEmail: body.pmEmail || "",
    propertyId: "",
  };
  if (!url) return Response.json(await recordJobEdit(row, null, ""));
  if (url.includes(productionBranchId)) return Response.json(await recordJobEdit(row, async () => [], productionBranchId));
  try {
    const sql = neon(databaseConnectionString(url));
    const query: Query = async (text, params = []) => (await sql.query(text, params)) as never[];
    const found = await query<{ branch: string | null }>(`SELECT current_setting('neon.branch_id', true) AS branch`);
    return Response.json(await recordJobEdit(row, query, found[0]?.branch ?? ""));
  } catch {
    return Response.json({ recorded: false, reason: "The test database did not save this edit." });
  }
}
