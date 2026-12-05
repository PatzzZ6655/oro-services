import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { createJob } from "@/lib/jobs-app/webhooks";
import { scheduleNewJobContacts } from "@/lib/platform/contacts/upsert-run";

export const maxDuration = 60;

export async function POST(request: Request) {
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return jobsJson({ ok: false, error: "bad_request", message: "That request was not valid." }, 400);
  }
  const result = await createJob(form);
  if (result.body.ok === true && typeof form.get("business") === "string") {
    const body = result.body;
    const business = form.get("business") === "emporo" ? "emporo" : "emoro";
    const returned = body.tenants ?? [];
    const named = [
      body.tenant1 ? { notionId: `${body.jobId}-1`, name: body.tenant1, phone: body.phone1, email: body.email1, role: "tenant" as const, googleContactId: "" } : null,
      body.tenant2 ? { notionId: `${body.jobId}-2`, name: body.tenant2, phone: body.phone2, email: "", role: "tenant" as const, googleContactId: "" } : null,
    ].filter((row) => row !== null);
    const seen = new Set(returned.map((row) => `${row.name}|${row.phone}|${row.email}`));
    await scheduleNewJobContacts({
      id: body.jobId,
      business,
      title: body.jobTitle,
      address: body.address,
      description: body.description || body.desc,
      status: "New Work Order",
      pmName: body.pmName,
      pmAgency: body.pmAgency,
      pmPhone: body.pmPhone,
      pmEmail: body.pmEmail,
      tenants: [
        ...returned.map((row, index) => ({ notionId: `${body.jobId}-${index}`, name: row.name, phone: row.phone, email: row.email, role: "tenant" as const, googleContactId: "" })),
        ...named.filter((row) => !seen.has(`${row.name}|${row.phone}|${row.email}`)),
      ],
    }, "new-job");
  }
  return jobsJson(result.body, result.status);
}
