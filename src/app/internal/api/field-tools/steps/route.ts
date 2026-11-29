import { connection } from "next/server";
import { publicOrigin } from "@/lib/auth/google";
import { currentUser } from "@/lib/auth/current";
import { isWaterJobId, listWaterJobs, parseWaterJob, readWaterJob, saveWaterJob, waterStepsQuery } from "@/lib/field-tools/water-steps-store";

export const maxDuration = 30;

function json(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "cache-control": "private, no-store", "x-robots-tag": "noindex, nofollow" },
  });
}

export async function GET(request: Request): Promise<Response> {
  await connection();
  const origin = request.headers.get("origin");
  if (origin && origin !== publicOrigin(request)) return json({ ok: false, message: "That request came from the wrong site." }, 403);
  const user = await currentUser();
  if (!user) return json({ ok: false, message: "Sign in again." }, 401);
  const id = new URL(request.url).searchParams.get("id") ?? "";
  try {
    const db = await waterStepsQuery();
    if (id) {
      const job = await readWaterJob(db, user.email, id);
      if (!job) return json({ ok: false, message: "That checklist was not found." }, 404);
      return json({ ok: true, job });
    }
    return json({ ok: true, jobs: await listWaterJobs(db, user.email) });
  } catch {
    return json({ ok: false, message: "Water steps aren't connected." }, 503);
  }
}

export async function POST(request: Request): Promise<Response> {
  await connection();
  const origin = request.headers.get("origin");
  if (origin && origin !== publicOrigin(request)) return json({ ok: false, message: "That request came from the wrong site." }, 403);
  const user = await currentUser();
  if (!user) return json({ ok: false, message: "Sign in again." }, 401);
  const body = (await request.json().catch(() => null)) as { job?: unknown } | null;
  const raw = body?.job;
  const id = raw && typeof raw === "object" && "id" in raw ? String((raw as { id?: unknown }).id ?? "") : "";
  if (!isWaterJobId(id)) return json({ ok: false, message: "That checklist id is not valid." }, 400);
  const job = parseWaterJob(raw, id);
  if (!job) return json({ ok: false, message: "That checklist was not valid." }, 400);
  try {
    const saved = await saveWaterJob(await waterStepsQuery(), user.email, job);
    if ("error" in saved) return json({ ok: false, message: saved.error }, 400);
    return json({ ok: true, updatedAt: saved.updatedAt });
  } catch {
    return json({ ok: false, message: "Water steps aren't connected." }, 503);
  }
}
