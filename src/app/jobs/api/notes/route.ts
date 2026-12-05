import { connection } from "next/server";
import { jobsJson, requireJobsUser } from "@/lib/jobs-app/guard";
import { normaliseNote, type ParsedNote } from "@/lib/jobs-app/job-notes";
import { bearerToken, noteReadSecret, noteSecretOk, patchJobNoteItems, readJobNotes, saveJobNote, storedFromParsed } from "@/lib/jobs-app/job-notes-store";
import { normaliseReminders, remindersHaveDates } from "@/lib/jobs-app/note-reminders";
import { syncPrivateReminders } from "@/lib/platform/calendar/note-reminders";

export const maxDuration = 30;

function parsedBody(value: unknown): ParsedNote {
  return normaliseNote(value);
}

function staffOrigin(request: Request): string {
  return new URL(request.url).origin;
}

async function publishReminders(input: { pageId: string; reminders: ReturnType<typeof normaliseReminders>; address: string; jobId: string; origin: string }) {
  if (!input.pageId || input.reminders.length === 0) return { calendar: "skipped" as const };
  const synced = await syncPrivateReminders({
    previous: [],
    next: input.reminders,
    address: input.address,
    jobId: input.jobId,
    noteId: input.pageId,
    origin: input.origin,
  });
  if (synced.reminders.some((reminder) => reminder.eventId)) {
    const patched = await patchJobNoteItems(input.pageId, { reminders: synced.reminders });
    if (!patched.ok) return { calendar: "failed" as const };
  }
  return { calendar: synced.calendar };
}

export async function POST(request: Request) {
  await connection();
  const denied = await requireJobsUser(request);
  if (denied) return denied;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jobsJson({ ok: false, error: "bad_request", message: "That request was not valid." }, 400);
  }
  const input = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  if (input.kind === "opportunity") {
    const jobId = typeof input.jobId === "string" ? input.jobId : "";
    const observed = typeof input.observed === "string" ? input.observed.trim() : "";
    const suggested = typeof input.suggested === "string" ? input.suggested.trim() : "";
    const remindOn = typeof input.remindOn === "string" ? input.remindOn.trim() : "";
    const address = typeof input.address === "string" ? input.address : "";
    const business = input.business === "emoro" || input.business === "emporo" ? input.business : "";
    if (!jobId || !observed || !suggested || !/^\d{4}-\d{2}-\d{2}$/.test(remindOn)) {
      return jobsJson({ ok: false, error: "bad_request", message: "Choose a job, what you saw, the suggested work, and when to be reminded." }, 400);
    }
    if (!remindersHaveDates(input.reminders)) return jobsJson({ ok: false, error: "bad_request", message: "Add a date for each reminder." }, 400);
    const reminders = normaliseReminders(input.reminders, suggested);
    const saved = await saveJobNote(
      storedFromParsed({
        text: `${observed}\n${suggested}`,
        parsed: { ...parsedBody({}), notes: [observed] },
        jobId,
        type: "opportunity",
        needsReview: false,
        draft: false,
        observed,
        suggested,
        remindOn,
        address,
        business,
        reminders,
      }),
    );
    if (!saved.ok) return jobsJson({ ok: false, error: saved.status === 503 ? "unconfigured" : "upstream", message: saved.message }, saved.status);
    const published = await publishReminders({ pageId: saved.pageId, reminders, address, jobId, origin: staffOrigin(request) });
    return jobsJson({ ok: true, pageId: saved.pageId, calendar: published.calendar });
  }
  const text = typeof input.text === "string" ? input.text.trim() : "";
  if (!text) return jobsJson({ ok: false, error: "bad_request", message: "Say a short note first." }, 400);
  if (!remindersHaveDates(input.reminders)) return jobsJson({ ok: false, error: "bad_request", message: "Add a date for each reminder." }, 400);
  const jobId = typeof input.jobId === "string" ? input.jobId : "";
  const address = typeof input.address === "string" ? input.address : "";
  const type = jobId ? "job" : "chore";
  const reminders = normaliseReminders(input.reminders, text);
  const saved = await saveJobNote(
    storedFromParsed({
      text,
      parsed: parsedBody(input.parsed),
      jobId,
      type,
      needsReview: input.needsReview === true,
      draft: input.draft === true,
      reminders,
    }),
  );
  if (!saved.ok) return jobsJson({ ok: false, error: saved.status === 503 ? "unconfigured" : "upstream", message: saved.message }, saved.status);
  const published = input.draft === true ? { calendar: "skipped" as const } : await publishReminders({ pageId: saved.pageId, reminders, address, jobId, origin: staffOrigin(request) });
  return jobsJson({ ok: true, pageId: saved.pageId, calendar: published.calendar });
}

export async function GET(request: Request) {
  await connection();
  if (!noteSecretOk(bearerToken(request.headers.get("authorization")), noteReadSecret())) {
    return jobsJson({ ok: false, error: "unauthorized", message: "Sign in again." }, 401);
  }
  const url = new URL(request.url);
  const openTodos = url.searchParams.get("openTodos") === "1";
  const jobId = url.searchParams.get("jobId") ?? "";
  const read = await readJobNotes(openTodos ? { openTodos: true } : { jobId });
  if (!read.ok) return jobsJson({ ok: false, error: read.status === 503 ? "unconfigured" : "upstream", message: read.message }, read.status);
  return jobsJson({ ok: true, notes: read.notes });
}
