import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { setupFromForm, startingStatus } from "@/lib/jobs-app/new-job-setup";
import { parseSituation, situationPlan } from "@/lib/jobs-app/situation";
import { applyNewJobSituation } from "@/lib/jobs-app/situation-apply";
import { patchJob } from "@/lib/jobs-app/job-record";
import { createJob } from "@/lib/jobs-app/webhooks";
import { createNativeJob } from "@/lib/platform/native-job/create";
import { nativeNewJobAllowed } from "@/lib/platform/native-job/plan";
import { scheduleNewJobContacts } from "@/lib/platform/contacts/upsert-run";
import { recordStepSkip } from "@/lib/platform/jobs/step-marks";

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
  const result = nativeNewJobAllowed(form) ? await createNativeJob(form) : await createJob(form);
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
    const setup = setupFromForm(form);
    const situation = form.has("access")
      ? setup.access === "vacant" ? "vacant" : setup.access === "landlord" ? "landlord" : "tenant"
      : parseSituation(form.get("situation"));
    const emergency = form.get("emergency") === "1";
    const hasEmail = [...returned, ...named].some((row) => row.email.includes("@"));
    const phone = body.phone1 || returned.find((row) => row.phone)?.phone || "";
    const plan = situationPlan(situation, emergency, hasEmail);
    if (form.has("jobType")) plan.status = startingStatus({ jobType: setup.jobType || "direct", access: setup.access });
    await applyNewJobSituation({
      jobId: body.jobId,
      business,
      phone,
      address: body.address,
      name: body.tenant1 || returned.find((row) => row.name)?.name || "",
      pmEmail: body.pmEmail,
      plan,
    });
    if (form.has("jobType") && body.jobId && plan.status) {
      await patchJob(body.jobId, { Status: { select: { name: plan.status } } }).catch(() => false);
    }
    if (plan.skipIntro && body.jobId) {
      await recordStepSkip({ business, jobId: body.jobId, step: "intro" }).catch(() => undefined);
    }
  }
  return jobsJson(result.body, result.status);
}
