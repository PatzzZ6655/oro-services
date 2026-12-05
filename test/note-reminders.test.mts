import assert from "node:assert/strict";
import test from "node:test";
import { noteNotionProperties } from "@/lib/jobs-app/job-notes";
import { clearJobNoteListCache, hideJobNote, type ReadNote } from "@/lib/jobs-app/job-notes-store";
import { filterViewNotes, notesForStaff, type ViewNote } from "@/lib/jobs-app/note-list";
import { earliestReminder, normaliseReminders, reminderLabel } from "@/lib/jobs-app/note-reminders";
import {
  deletePrivateReminderEvents,
  hideNoteAndClearReminders,
  nextCalendarDate,
  noteRemindersCalendarId,
  privateReminderEvent,
  reminderEndDateTime,
  syncPrivateReminders,
} from "@/lib/platform/calendar/note-reminders";

const shared = "c_b4565175fe1c131942f0c08d05f4520023ca4a55886bf25f0a371754ba515ae0@group.calendar.google.com";
const calendarId = "oro-reminders@group.calendar.google.com";

const env = {
  NOTE_REMINDERS_CALENDAR_ID: calendarId,
  GOOGLE_CALENDAR_CLIENT_ID: "cal-client",
  GOOGLE_CALENDAR_CLIENT_SECRET: "cal-secret",
  GOOGLE_CALENDAR_REFRESH_TOKEN: "cal-refresh",
  GOOGLE_CLIENT_ID: "staff-client",
  GOOGLE_CLIENT_SECRET: "staff-secret",
  CALENDAR_SYNC_ENABLED: "",
  PLATFORM_AUTOMATION_LIVE: "1",
};

function reminder(extra: Partial<{ id: string; title: string; date: string; time: string; eventId: string }> = {}) {
  return {
    id: extra.id ?? "ab12cd34",
    title: extra.title ?? "TEST",
    date: extra.date ?? "2026-12-06",
    time: extra.time ?? "",
    eventId: extra.eventId ?? "",
  };
}

test("a private reminder is all-day or timed, with no guests and a popup only", () => {
  const allDay = privateReminderEvent({
    title: "TEST",
    date: "2026-12-06",
    time: "",
    address: "1 Test Street",
    jobId: "abc",
    noteUrl: "https://www.orosvc.com/jobs/note/list?note=abc",
  });
  assert.equal(allDay.summary, "Reminder: TEST – 1 Test Street");
  assert.deepEqual(allDay.start, { date: "2026-12-06" });
  assert.deepEqual(allDay.end, { date: "2026-12-07" });
  assert.equal(allDay.visibility, "private");
  assert.equal("attendees" in allDay, false);
  assert.deepEqual(allDay.reminders, { useDefault: false, overrides: [{ method: "popup", minutes: 10 }] });
  assert.match(String(allDay.description), /Address: 1 Test Street/);
  assert.match(String(allDay.description), /Job ID: abc/);
  assert.match(String(allDay.description), /Note: https:\/\/www\.orosvc\.com\/jobs\/note\/list\?note=abc/);
  const timed = privateReminderEvent({ title: "TEST", date: "2026-12-06", time: "23:50", address: "", jobId: "", noteUrl: "https://www.orosvc.com/jobs/note/list?note=note" });
  assert.equal(timed.summary, "Reminder: TEST");
  assert.deepEqual(timed.start, { dateTime: "2026-12-06T23:50:00", timeZone: "Australia/Melbourne" });
  assert.equal(reminderEndDateTime("2026-12-06", "23:50"), "2026-12-07T00:20:00");
  assert.equal(nextCalendarDate("2026-12-31"), "2027-01-01");
  const bare = privateReminderEvent({ title: "Bins", date: "2026-12-08", time: "09:00", address: "", jobId: "", noteUrl: "" });
  assert.equal(JSON.stringify(bare).includes("email"), false);
});

test("the reminders calendar id is configurable and cannot be primary or a shared job calendar", () => {
  assert.equal(noteRemindersCalendarId({}), "");
  assert.equal(noteRemindersCalendarId({ NOTE_REMINDERS_CALENDAR_ID: "primary" }), "");
  assert.equal(noteRemindersCalendarId({ NOTE_REMINDERS_CALENDAR_ID: shared }), "");
  assert.equal(noteRemindersCalendarId({ NOTE_REMINDERS_CALENDAR_ID: calendarId }), calendarId);
});

test("creating and editing a reminder updates the same event and a removal deletes it", async () => {
  const seen: { url: string; method: string; body: string }[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const raw = init?.body;
    const body = typeof raw === "string" ? raw : raw instanceof URLSearchParams ? raw.toString() : "";
    seen.push({ url, method: init?.method ?? "GET", body });
    if (url.includes("oauth2.googleapis.com")) return Response.json({ access_token: "ya29.test" });
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    return Response.json({ id: url.includes("/events/") ? "evt-1" : "evt-new" });
  }) as typeof fetch;
  const skipped = await syncPrivateReminders({ previous: [], next: [reminder()], address: "1 Test Street", jobId: "job", noteId: "note" }, fetchImpl, {});
  assert.equal(skipped.calendar, "skipped");
  assert.equal(seen.length, 0);
  const inserted = await syncPrivateReminders({ previous: [], next: [reminder()], address: "1 Test Street", jobId: "job", noteId: "note" }, fetchImpl, env);
  assert.equal(inserted.calendar, "synced");
  assert.equal(inserted.reminders[0]?.eventId, "evt-new");
  assert.match(seen[1]?.url ?? "", /\/calendars\/oro-reminders%40group\.calendar\.google\.com\/events\?sendUpdates=none$/);
  assert.equal(seen[1]?.method, "POST");
  const created = JSON.parse(seen[1]?.body ?? "{}") as { attendees?: unknown; visibility?: string };
  assert.equal(created.attendees, undefined);
  assert.equal(created.visibility, "private");
  assert.match(seen[0]?.body ?? "", /client_id=cal-client/);
  assert.equal((seen[0]?.body ?? "").includes("staff-secret"), false);
  assert.equal(seen.some((call) => call.url.includes(shared)), false);
  seen.length = 0;
  const same = await syncPrivateReminders(
    { previous: inserted.reminders, next: inserted.reminders, address: "1 Test Street", jobId: "job", noteId: "note" },
    fetchImpl,
    env,
  );
  assert.equal(same.reason, "unchanged");
  assert.equal(seen.length, 0);
  const patched = await syncPrivateReminders(
    { previous: inserted.reminders, next: [{ ...inserted.reminders[0]!, time: "09:30" }], address: "1 Test Street", jobId: "job", noteId: "note" },
    fetchImpl,
    env,
  );
  assert.equal(patched.reminders[0]?.eventId, "evt-1");
  assert.equal(seen.at(-1)?.method, "PATCH");
  assert.match(seen.at(-1)?.url ?? "", /\/events\/evt-new\?sendUpdates=none$/);
  seen.length = 0;
  const removed = await syncPrivateReminders({ previous: patched.reminders, next: [], address: "", jobId: "", noteId: "note" }, fetchImpl, env);
  assert.equal(removed.reminders.length, 0);
  assert.equal(seen.at(-1)?.method, "DELETE");
  assert.match(seen.at(-1)?.url ?? "", /sendUpdates=none/);
  const blocked = await syncPrivateReminders({ previous: [], next: [reminder()], address: "1 Test Street", jobId: "job", noteId: "note" }, fetchImpl, {
    ...env,
    NOTE_REMINDERS_CALENDAR_ID: "primary",
  });
  assert.equal(blocked.calendar, "skipped");
  assert.equal(seen.some((call) => call.url.includes("/calendar/v3/calendars/primary")), false);
});

test("deleting a note removes its private events", async () => {
  const previousToken = process.env.NOTION_TOKEN;
  const previousSource = process.env.NOTION_JOB_NOTES_DATA_SOURCE;
  const source = "42391037-f9ca-8113-b1ea-000b32047d1e";
  const id = "d".repeat(32);
  process.env.NOTION_TOKEN = "test-token";
  process.env.NOTION_JOB_NOTES_DATA_SOURCE = source;
  clearJobNoteListCache();
  const calls: string[] = [];
  const page = {
    parent: { type: "data_source_id", data_source_id: source },
    properties: {
      Items: {
        rich_text: [
          {
            plain_text: JSON.stringify({
              text: "TEST bins",
              materials: [],
              tools: [],
              notes: ["bins"],
              todos: [],
              reminders: [reminder({ eventId: "evt-keep" })],
            }),
          },
        ],
      },
    },
  };
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push(`${init?.method ?? "GET"} ${url}`);
    if (url.includes("oauth2.googleapis.com")) return Response.json({ access_token: "ya29.test" });
    if (url.includes("calendar/v3")) return new Response(null, { status: 204 });
    return new Response(JSON.stringify(page), { status: 200 });
  };
  try {
    const hidden = await hideNoteAndClearReminders(id, fetchImpl, env);
    assert.equal(hidden.ok, true);
    assert.equal(calls.some((call) => call.startsWith("DELETE") && call.includes("oro-reminders") && call.includes("evt-keep") && call.includes("sendUpdates=none")), true);
    assert.equal(calls.some((call) => call.includes(shared)), false);
    assert.equal(calls.some((call) => call.startsWith("PATCH") && call.includes(`/pages/${id}`)), true);
    const untouched = await deletePrivateReminderEvents([reminder({ eventId: "evt-keep" })], fetchImpl, { ...env, NOTE_REMINDERS_CALENDAR_ID: shared });
    assert.equal(untouched, undefined);
    assert.equal(calls.filter((call) => call.includes(shared)).length, 0);
    let seen: unknown = null;
    await hideJobNote(id, fetchImpl, async (items) => {
      seen = items.reminders;
    });
    assert.equal(Array.isArray(seen), true);
  } finally {
    clearJobNoteListCache();
    if (previousToken === undefined) delete process.env.NOTION_TOKEN;
    else process.env.NOTION_TOKEN = previousToken;
    if (previousSource === undefined) delete process.env.NOTION_JOB_NOTES_DATA_SOURCE;
    else process.env.NOTION_JOB_NOTES_DATA_SOURCE = previousSource;
  }
});

test("reminders are stored on the note and the list sorts them by date", () => {
  const cleaned = normaliseReminders(
    [
      { id: "aa11bb22", title: "", date: "2026-12-09", time: "9:00" },
      { date: "" },
      { title: "extra", date: "2026-12-01", time: "25:00" },
    ],
    "Tape",
  );
  assert.equal(cleaned.length, 2);
  assert.equal(cleaned[0]?.title, "Tape");
  assert.equal(cleaned[0]?.time, "");
  assert.equal(cleaned[1]?.time, "");
  const properties = noteNotionProperties({
    title: "Tape",
    text: "buy tape",
    jobId: "",
    type: "chore",
    needsReview: false,
    draft: false,
    materials: [],
    tools: [],
    notes: [],
    todos: [],
    reminders: [reminder({ title: "Tape", time: "09:00" })],
  });
  const items = JSON.parse((properties.Items as { rich_text: Array<{ text: { content: string } }> }).rich_text[0]!.text.content) as { reminders: { title: string }[] };
  assert.equal(items.reminders[0]?.title, "Tape");
  const plain = noteNotionProperties({
    title: "Tape",
    text: "buy tape",
    jobId: "",
    type: "chore",
    needsReview: false,
    draft: false,
    materials: [],
    tools: [],
    notes: [],
    todos: [],
  });
  const plainItems = JSON.parse((plain.Items as { rich_text: Array<{ text: { content: string } }> }).rich_text[0]!.text.content) as { reminders?: unknown };
  assert.equal(plainItems.reminders, undefined);
  const note = (id: string, date: string): ReadNote => ({
    id,
    title: id,
    jobId: "",
    type: "chore",
    items: { materials: [], tools: [], notes: [], todos: [], reminders: [reminder({ id, title: id, date })] },
    cost: 0,
    created: "2026-12-01",
    savedAt: "2026-12-01T00:00:00.000Z",
    needsReview: false,
    open: false,
  });
  const visible = notesForStaff([note("later", "2026-12-20"), note("sooner", "2026-12-06"), { ...note("none", "2026-12-01"), items: { materials: [], tools: [], notes: [], todos: [] } }]);
  assert.equal(reminderLabel(visible[1]!.reminders[0]!), "Reminder 06/12/2026 sooner");
  assert.equal(earliestReminder(visible[0]!.reminders) > earliestReminder(visible[1]!.reminders), true);
  assert.deepEqual(filterViewNotes(visible, { kind: "reminders", thisWeek: false, query: "", now: new Date("2026-12-06T00:00:00.000Z"), jobs: [] }).map((item) => item.id), ["sooner", "later"]);
  const blank: ViewNote = { ...visible[2]!, reminders: [] };
  assert.equal(filterViewNotes([blank], { kind: "reminders", thisWeek: false, query: "", now: new Date(), jobs: [] }).length, 0);
});
