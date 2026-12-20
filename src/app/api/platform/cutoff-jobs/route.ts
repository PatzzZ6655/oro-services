import { connection } from "next/server";
import { listAllNotionJobs } from "@/lib/sms-reply-jobs";

export const maxDuration = 30;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

/**
 * Read-only job list for OpenClaw.
 * Jobs created after 7 December 2026 in Melbourne come from the own database when PLATFORM_NEON_PRIMARY=1.
 * Older jobs stay on Notion. This route writes nothing and sends nothing.
 * OpenClaw curls it with Authorization: Bearer $CRON_SECRET.
 */
export async function GET(request: Request): Promise<Response> {
  await connection();
  const secret = process.env.CRON_SECRET?.trim() ?? "";
  if (secret.length < 16 || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return json({ ok: false, message: "That cron secret was not accepted." }, 401);
  }
  const listed = await listAllNotionJobs();
  if (!listed.body.ok) return json({ ok: false, message: listed.body.message }, listed.status);
  return json({
    ok: true,
    cutoff: "2026-12-07",
    timezone: "Australia/Melbourne",
    jobs: listed.body.jobs.map((job) => ({
      jobId: job.jobId,
      business: job.business,
      title: job.title,
      address: job.address,
      status: job.status,
      scheduled: job.scheduled,
      tenant: job.tenant ?? "",
      tenantPhone: job.tenantPhone ?? "",
      tenantEmail: job.tenantEmail ?? "",
      pmEmail: job.pmEmail ?? "",
      createdAt: job.createdAt ?? "",
      departedAt: job.departedAt ?? "",
      completedAt: job.completedAt ?? "",
      keyPickupOn: job.keyPickupOn ?? "",
      keysReturned: job.keysReturned === true,
      keyEmailStatus: job.keyEmailStatus ?? "",
      description: job.description ?? "",
    })),
  });
}
