import { neonOnlyOn } from "@/lib/platform/cutover/flags";
import { neon } from "@neondatabase/serverless";
import { connection } from "next/server";
import { currentUser } from "@/lib/auth/current";
import { databaseConnectionString } from "@/lib/jobs/connection";
import { productionBranchId } from "@/lib/platform/automations/types";
import type { JobFields } from "@/lib/platform/jobs/edit";
import { cleanJobDetails, type JobDetails } from "@/lib/jobs-app/job-details";
import { cleanVisitPlace, type JobVisit } from "@/lib/platform/jobs/visits";
import { recordJobEdit } from "@/lib/platform/jobs/shadow-record";
import type { Query } from "@/lib/jobs/queries";
import type { SampleJob } from "@/lib/platform-jobs/sample";

function cleanVisits(value: unknown): JobVisit[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as { id?: unknown; date?: unknown; time?: unknown; place?: unknown; eventId?: unknown };
    const date = typeof row.date === "string" ? row.date.trim() : "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
    const time = typeof row.time === "string" && /^\d{2}:\d{2}$/.test(row.time.trim()) ? row.time.trim() : "";
    return [{
      id: typeof row.id === "string" && row.id.trim() ? row.id.trim().slice(0, 40) : "",
      date,
      time,
      place: cleanVisitPlace(typeof row.place === "string" ? row.place : ""),
      eventId: typeof row.eventId === "string" ? row.eventId.trim().slice(0, 120) : "",
    }];
  });
}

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
  visits?: unknown;
  notify?: boolean;
  ccPm?: boolean;
  details?: Partial<JobDetails> | null;
};

export async function POST(request: Request) {
  await connection();
  const user = await currentUser();
  if (!user) return Response.json({ recorded: false, reason: "Sign in first." }, { status: 401 });
  if (neonOnlyOn()) return Response.json({ recorded: false, reason: "This old job editor is retired. Use the current job list." }, { status: 410 });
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
    visits: cleanVisits(body.visits),
    notify: body.notify === true,
    ccPm: body.ccPm === true,
    details: body.details ? cleanJobDetails(body.details) : undefined,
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
