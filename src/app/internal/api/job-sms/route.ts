import { connection } from "next/server";
import { publicOrigin } from "@/lib/auth/google";
import { currentUser } from "@/lib/auth/current";
import { findSmsPick, searchSmsPicks, type SmsPick } from "@/lib/sms-job-pick";
import { loadSmsPicks } from "@/lib/sms-job-pick-live";
import { loadIntroDetails } from "@/lib/platform/jobs/intro-details";

export const maxDuration = 60;

function json(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow" },
  });
}

function share(job: SmsPick) {
  return {
    id: job.id,
    business: job.business,
    title: job.title,
    address: job.address,
    status: job.status,
    vacant: job.vacant,
    tenantName: job.tenantName,
    tenantPhone: job.tenantPhone,
    tenants: job.tenants ?? [],
    temporaryContacts: job.temporaryContacts ?? [],
    description: job.description ?? "",
    area: job.area ?? "",
    time: job.time ?? "",
    visits: job.visits ?? "",
    pmName: job.pmName,
    pmPhone: job.pmPhone,
    brand: job.brand,
  };
}

export async function POST(request: Request): Promise<Response> {
  await connection();
  const origin = request.headers.get("origin");
  if (origin && origin !== publicOrigin(request)) return json({ ok: false, message: "That request came from the wrong site." }, 403);
  const user = await currentUser();
  if (!user) return json({ ok: false, message: "Sign in again." }, 401);
  const body = (await request.json().catch(() => null)) as { q?: unknown; id?: unknown } | null;
  const loaded = await loadSmsPicks();
  if (!loaded.ok) return json({ ok: false, message: loaded.message }, loaded.message.includes("connected") ? 503 : 502);
  const id = typeof body?.id === "string" ? body.id.trim() : "";
  if (id) {
    const job = findSmsPick(loaded.jobs, id);
    if (!job) return json({ ok: false, message: "That job was not found." }, 404);
    const details = await loadIntroDetails(job.id);
    return json({ ok: true, job: share({ ...job, ...details }) });
  }
  const query = typeof body?.q === "string" ? body.q : "";
  return json({ ok: true, jobs: searchSmsPicks(loaded.jobs, query).map(share) });
}
