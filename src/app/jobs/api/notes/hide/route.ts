import { connection } from "next/server";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { hideNoteAndClearReminders } from "@/lib/platform/calendar/note-reminders";

export const maxDuration = 30;

export async function POST(request: Request) {
  await connection();
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => null)) as { id?: unknown } | null;
  const id = typeof body?.id === "string" ? body.id : "";
  const hidden = await hideNoteAndClearReminders(id);
  if (!hidden.ok) {
    return jobsJson({ ok: false, error: hidden.status === 503 ? "unconfigured" : "upstream", message: hidden.message }, hidden.status);
  }
  return jobsJson({ ok: true });
}
