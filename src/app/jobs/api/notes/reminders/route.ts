import { connection } from "next/server";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { loadJobNote, patchJobNoteItems } from "@/lib/jobs-app/job-notes-store";
import { normaliseReminders, remindersHaveDates } from "@/lib/jobs-app/note-reminders";
import { syncPrivateReminders } from "@/lib/platform/calendar/note-reminders";

export const maxDuration = 30;

export async function POST(request: Request) {
  await connection();
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  const body = (await request.json().catch(() => null)) as { id?: unknown; reminders?: unknown; address?: unknown } | null;
  const id = typeof body?.id === "string" ? body.id : "";
  if (!remindersHaveDates(body?.reminders)) return jobsJson({ ok: false, error: "bad_request", message: "Add a date for each reminder." }, 400);
  const loaded = await loadJobNote(id);
  if (!loaded.ok) return jobsJson({ ok: false, error: loaded.status === 503 ? "unconfigured" : "upstream", message: loaded.message }, loaded.status);
  const fallback = loaded.title || "Note";
  const next = normaliseReminders(body?.reminders, fallback);
  const address = typeof body?.address === "string" && body.address.trim() ? body.address.trim().slice(0, 200) : (loaded.items.address ?? "");
  const synced = await syncPrivateReminders({
    previous: normaliseReminders(loaded.items.reminders, fallback),
    next,
    address,
    jobId: loaded.jobId,
    noteId: loaded.id,
    origin: new URL(request.url).origin,
  });
  const patched = await patchJobNoteItems(loaded.id, { reminders: synced.reminders });
  if (!patched.ok) return jobsJson({ ok: false, error: patched.status === 503 ? "unconfigured" : "upstream", message: patched.message }, patched.status);
  return jobsJson({ ok: true, reminders: synced.reminders, calendar: synced.calendar });
}
