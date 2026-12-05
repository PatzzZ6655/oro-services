import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { noteNotionProperties, notePropertyNames } from "@/lib/jobs-app/job-notes";
import { notesForStaff, filterViewNotes, type ViewNote } from "@/lib/jobs-app/note-list";
import { notesFromNotion, type ReadNote } from "@/lib/jobs-app/job-notes-store";
import {
  addCalendarMonths,
  opportunityAfterAction,
  opportunityDue,
  opportunityPhotosHref,
  opportunityQuoteHref,
  opportunityRemindOn,
  sortByRemindDate,
} from "@/lib/jobs-app/opportunity";
import { opportunityReminderText } from "@/lib/job-status/opportunity-remind";
import { callbackFamily } from "@/lib/job-status/telegram-dispatch";

const today = "2026-12-06";

function view(input: Partial<ViewNote> & Pick<ViewNote, "id" | "remindOn">): ViewNote {
  return {
    title: input.title ?? "Repaint",
    body: input.body ?? "reseal",
    jobId: input.jobId ?? "a".repeat(32),
    type: "opportunity",
    created: "2026-12-01",
    savedAt: input.savedAt ?? "2026-12-01T00:00:00.000Z",
    observed: input.observed ?? "vents",
    suggested: input.suggested ?? "repaint",
    ...input,
    reminders: input.reminders ?? [],
  };
}

test("a future opportunity keeps the same Notion fields and a remind date", () => {
  assert.equal(addCalendarMonths("2026-12-06", 3), "2027-03-06");
  assert.equal(addCalendarMonths("2026-01-31", 1), "2026-02-28");
  assert.equal(opportunityRemindOn({ months: 4, today }), "2027-04-06");
  assert.equal(opportunityRemindOn({ date: "2027-06-01", months: 1, today }), "2027-06-01");
  const properties = noteNotionProperties({
    title: "Repaint the eaves",
    text: "Vents are in.\nRepaint and reseal.",
    jobId: "a".repeat(32),
    type: "opportunity",
    needsReview: false,
    draft: false,
    materials: [],
    tools: [],
    notes: ["Vents are in."],
    todos: [],
    observed: "Vents are in.",
    suggested: "Repaint and reseal.",
    remindOn: "2027-04-06",
    address: "12 Test Street",
    business: "emoro",
  });
  assert.deepEqual(Object.keys(properties), [...notePropertyNames]);
  assert.equal((properties.Type as { select: { name: string } }).select.name, "Opportunity");
  const items = JSON.parse((properties.Items as { rich_text: Array<{ text: { content: string } }> }).rich_text[0]!.text.content) as { kind: string; remindOn: string };
  assert.equal(items.kind, "opportunity");
  assert.equal(items.remindOn, "2027-04-06");
  const chore = noteNotionProperties({
    title: "Bins",
    text: "Bins",
    jobId: "",
    type: "chore",
    needsReview: false,
    draft: false,
    materials: [],
    tools: [],
    notes: [],
    todos: [],
  });
  assert.equal((chore.Type as { select: { name: string } }).select.name, "Chore");
});

test("pending opportunities are due once and sort overdue first", () => {
  assert.equal(opportunityDue({ done: false, remindOn: today, remindedOn: "" }, today), true);
  assert.equal(opportunityDue({ done: false, remindOn: today, remindedOn: today }, today), false);
  assert.equal(opportunityDue({ done: true, remindOn: today, remindedOn: "" }, today), false);
  assert.equal(opportunityDue({ done: false, remindOn: "2027-01-01", remindedOn: "" }, today), false);
  const notes = [
    view({ id: "later", remindOn: "2027-02-01", savedAt: "2026-12-02T00:00:00.000Z" }),
    view({ id: "overdue", remindOn: "2026-11-01", savedAt: "2026-12-01T00:00:00.000Z" }),
    view({ id: "due", remindOn: today, savedAt: "2026-12-03T00:00:00.000Z" }),
  ];
  assert.deepEqual(sortByRemindDate(notes, today).map((note) => note.id), ["overdue", "due", "later"]);
  const read = notesFromNotion({
    results: [{
      id: "c".repeat(32),
      created_time: "2026-12-01T00:00:00.000Z",
      properties: {
        Name: { title: [{ plain_text: "Repaint" }] },
        Job: { rich_text: [{ plain_text: "a".repeat(32) }] },
        Type: { select: { name: "Opportunity" } },
        Items: { rich_text: [{ plain_text: JSON.stringify({ kind: "opportunity", observed: "vents", suggested: "repaint", remindOn: today, done: false, text: "vents", materials: [], tools: [], notes: [], todos: [] }) }] },
        Created: { date: { start: "2026-12-01" } },
      },
    }],
  });
  const visible = notesForStaff(read);
  assert.equal(visible[0]?.type, "opportunity");
  assert.deepEqual(filterViewNotes(visible, { kind: "opportunity", thisWeek: false, query: "", now: new Date("2026-12-06T01:00:00.000Z"), jobs: [] }).map((note) => note.id), [visible[0]!.id]);
  const done = notesForStaff([{ ...read[0]!, items: { ...read[0]!.items, done: true } } satisfies ReadNote]);
  assert.equal(done.length, 0);
  const snoozed = opportunityAfterAction({ observed: "vents", suggested: "repaint", remindOn: today, remindedOn: today, done: false, remindToken: "ab".repeat(8) }, "snooze", today);
  assert.equal(snoozed.done, false);
  assert.equal(snoozed.remindOn, "2027-01-06");
  assert.equal(snoozed.remindedOn, "");
  assert.equal(opportunityAfterAction(snoozed, "done", today).done, true);
});

test("the reminder is a Telegram note to Pat and not a customer message", () => {
  const jobId = "a".repeat(32);
  const text = opportunityReminderText({
    address: "12 Test Street",
    suggested: "Repaint and reseal",
    observed: "Roof vents are in",
    jobHref: `https://www.orosvc.com/jobs/job/${jobId}?business=emoro`,
    quoteHref: opportunityQuoteHref({ jobId, business: "emoro", address: "12 Test Street", title: "Repaint" }).replace(/^\//, "https://www.orosvc.com/"),
    noteHref: `https://www.orosvc.com/jobs/note/list?note=${jobId}`,
    photosHref: `https://www.orosvc.com${opportunityPhotosHref(jobId)}`,
  });
  assert.match(text, /以后的机会/);
  assert.match(text, /12 Test Street/);
  assert.match(text, /Repaint and reseal/);
  assert.match(text, /\/quote\?/);
  assert.match(text, /\/jobs\/photos\?job=/);
  assert.equal(text.includes("sms:"), false);
  assert.equal(text.toLowerCase().includes("tenant"), false);
  assert.equal(callbackFamily("od." + "ab".repeat(16)), "opportunity");
  assert.equal(callbackFamily("os." + "ab".repeat(16)), "opportunity");
  const groups = readFileSync(new URL("../src/lib/jobs-app/note-groups.ts", import.meta.url), "utf8");
  const screen = readFileSync(new URL("../src/components/jobs/note-screen.tsx", import.meta.url), "utf8");
  const list = readFileSync(new URL("../src/components/jobs/view-notes.tsx", import.meta.url), "utf8");
  const check = readFileSync(new URL("../src/app/api/platform/chase/check/route.ts", import.meta.url), "utf8");
  const remind = readFileSync(new URL("../src/lib/job-status/opportunity-remind.ts", import.meta.url), "utf8");
  assert.match(groups, /Future opportunity/);
  assert.match(screen, /group === "opportunity"/);
  assert.match(screen, /Don't save/);
  assert.match(screen, /Photos for this job/);
  assert.match(list, /Opportunities/);
  assert.match(check, /runReminderCheck/);
  assert.match(remind, /sendMessage/);
  assert.equal(remind.includes("passesTestJobGate"), false);
  assert.equal(remind.includes("sms:"), false);
  assert.equal(remind.includes("PLATFORM_AUTOMATION_LIVE"), false);
  assert.equal(screen.includes("PLATFORM_AUTOMATION_LIVE"), false);
});
