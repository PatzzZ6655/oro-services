import { connection } from "next/server";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { listJobNotes } from "@/lib/jobs-app/job-notes-store";
import { notesForStaff } from "@/lib/jobs-app/note-list";

export const maxDuration = 30;

export async function GET(request: Request) {
  await connection();
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  const read = await listJobNotes();
  if (!read.ok) return jobsJson({ ok: false, error: "upstream", message: read.message }, read.status);
  return Response.json(
    { ok: true, notes: notesForStaff(read.notes) },
    { status: 200, headers: { "cache-control": "private, max-age=30" } },
  );
}
