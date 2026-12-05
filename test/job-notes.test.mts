import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { inflateSync } from "node:zlib";
import { deletedNoteItems, normaliseNote, noteCost, noteNotionProperties, notePropertyNames, resolveNoteDate } from "@/lib/jobs-app/job-notes";
import { clearJobNoteListCache, hideJobNote, isJobNotePage, listJobNotes, noteSecretOk, type ReadNote } from "@/lib/jobs-app/job-notes-store";
import { filterViewNotes, jobLink, noteSwipeEnd, noteSwipeOffset, notesForStaff } from "@/lib/jobs-app/note-list";
import { guessNoteJob, isOpenClawTestJob, jobsInGroup, noteJobSections, scheduledOnToday, type NoteJob } from "@/lib/jobs-app/note-groups";

function pngRgb(png: Buffer, x: number, y: number): number[] {
  return pngRow(png, y).subarray(x * 3, x * 3 + 3).toJSON().data;
}

function pngHasNavy(png: Buffer): boolean {
  const height = png.readUInt32BE(20);
  for (let y = 0; y < height; y += 4) {
    const row = pngRow(png, y);
    for (let i = 0; i < row.length; i += 12) {
      const red = row[i] ?? 0;
      const blue = row[i + 2] ?? 0;
      if (red < 50 && blue > 70) return true;
    }
  }
  return false;
}

function pngRow(png: Buffer, y: number): Buffer {
  let off = 8;
  const parts: Buffer[] = [];
  let width = 0;
  let height = 0;
  while (off < png.length) {
    const len = png.readUInt32BE(off);
    const type = png.subarray(off + 4, off + 8).toString();
    const data = png.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
    } else if (type === "IDAT") parts.push(data);
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const stride = width * 3;
  const rows: Buffer[] = [];
  let cursor = 0;
  const paeth = (a: number, b: number, c: number) => {
    const pa = Math.abs(b - c);
    const pb = Math.abs(a - c);
    const pc = Math.abs(a + b - 2 * c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let rowIndex = 0; rowIndex < height; rowIndex += 1) {
    const filter = raw[cursor];
    cursor += 1;
    const row = Buffer.alloc(stride);
    const prev = rows[rowIndex - 1] ?? Buffer.alloc(stride);
    for (let i = 0; i < stride; i += 1) {
      const value = raw[cursor];
      cursor += 1;
      const left = i >= 3 ? row[i - 3]! : 0;
      const up = prev[i]!;
      const upLeft = i >= 3 ? prev[i - 3]! : 0;
      let next = value;
      if (filter === 1) next = (value + left) & 255;
      else if (filter === 2) next = (value + up) & 255;
      else if (filter === 3) next = (value + Math.floor((left + up) / 2)) & 255;
      else if (filter === 4) next = (value + paeth(left, up, upLeft)) & 255;
      row[i] = next;
    }
    rows.push(row);
    if (rowIndex === y) return row;
  }
  return Buffer.alloc(stride);
}

const today = "2026-11-25";
const now = new Date("2026-11-25T01:00:00.000Z");

function job(partial: Partial<NoteJob> & Pick<NoteJob, "business" | "jobId" | "status">): NoteJob {
  return {
    title: partial.title ?? "Job",
    address: partial.address ?? "",
    scheduled: partial.scheduled ?? "",
    tenant: partial.tenant ?? "",
    customer: partial.customer ?? "",
    ...partial,
  };
}

const sample: NoteJob[] = [
  job({ business: "emporo", jobId: "b".repeat(32), status: "In Progress", address: "9 River St", scheduled: "2026-11-25", tenant: "Lee" }),
  job({ business: "emoro", jobId: "a".repeat(32), status: "In Progress", address: "12 Smith St", scheduled: "2026-11-25", tenant: "Sam" }),
  job({ business: "emoro", jobId: "c".repeat(32), status: "In Progress", address: "4 Park St", scheduled: "2026-11-26", tenant: "Jo" }),
  job({ business: "emoro", jobId: "d".repeat(32), status: "Contacting Tenant 1", address: "8 Hill St", tenant: "Pat" }),
  job({ business: "emporo", jobId: "e".repeat(32), status: "Quoting", address: "1 Bay St", tenant: "Alex" }),
];

test("note groups follow the OpenClaw Slack lists", () => {
  const quotingToday = job({ business: "emoro", jobId: "f".repeat(32), status: "Quoting", address: "3 Oak St", scheduled: "2026-11-24T22:00:00Z", tenant: "Mia" });
  const waiting = job({ business: "emporo", jobId: "g".repeat(32), status: "Contacting Tenant (Waiting)", address: "2 Bay St", tenant: "Jo" });
  const laterContact = job({ business: "emoro", jobId: "h".repeat(32), status: "Contacting Owner", address: "6 Lane", tenant: "Ann" });
  const approved = job({ business: "emoro", jobId: "i".repeat(32), status: "Quote (Approved)", address: "7 Pine St", tenant: "Bo" });
  const testWord = job({ business: "emoro", jobId: "j".repeat(32), status: "In Progress", title: "A TEST visit", address: "9 TEST St", scheduled: "2026-11-25", customer: "Sam" });
  const addressOnly = job({ business: "emoro", jobId: "k".repeat(32), status: "New Work Order", title: "Real repair", address: "TEST 9 Road", scheduled: "2026-11-25" });
  const rows = [...sample, quotingToday, waiting, laterContact, approved, testWord, addressOnly];

  assert.equal(scheduledOnToday("2026-11-24T23:00:00Z", today), true);
  const collectKey = job({ business: "emoro", jobId: "m".repeat(32), status: "In Progress (Collect Key)", address: "10 Loraine Av", scheduled: "" });
  const withVariant = [...rows, collectKey];
  const progress = jobsInGroup(withVariant, "progress", today);
  const activeProgress = noteJobSections(withVariant, "active", today).find((section) => section.label === "In Progress")?.jobs ?? [];
  assert.deepEqual(progress.map((item) => item.jobId), activeProgress.map((item) => item.jobId));
  assert.deepEqual(progress.map((item) => item.jobId[0]), ["a", "c", "b", "m"]);
  assert.equal(progress.some((item) => item.status === "Quoting"), false);
  assert.equal(progress.some((item) => item.jobId[0] === "k"), false);
  assert.deepEqual(
    jobsInGroup(rows, "contacting", today).map((item) => item.status),
    ["Contacting Tenant 1", "Contacting Tenant (Waiting)", "Contacting Owner"],
  );
  const active = noteJobSections(rows, "active", today).map((section) => section.label);
  assert.deepEqual(active, ["New Work Order", "Quoting", "Quote (Approved)", "In Progress", "Contacting"]);
  assert.equal(isOpenClawTestJob(testWord), true);
  assert.equal(isOpenClawTestJob(addressOnly), false);
  assert.equal(jobsInGroup(rows, "chore", today).length, 0);
});

test("a spoken day becomes a Melbourne date and the wording stays", () => {
  assert.equal(resolveNoteDate("明天", now), "2026-11-26");
  assert.equal(resolveNoteDate("Friday", now), "2026-11-27");
  const parsed = normaliseNote(
    {
      materials: [{ item: "生料带", qty: "2", cost_aud: 8.5, store: "Bunnings" }, { item: "" }],
      tools_to_bring: ["梯子"],
      notes: ["厨房漏水"],
      todos: [{ text: "买胶", due: "明天" }],
    },
    now,
  );
  assert.equal(parsed.materials[0]?.item, "生料带");
  assert.equal(parsed.materials[0]?.costAud, 8.5);
  assert.deepEqual(parsed.tools, ["梯子"]);
  assert.equal(parsed.todos[0]?.due, "2026-11-26");
  assert.equal(noteCost(parsed.materials), 8.5);
});

test("a note maps onto the new database and not the Jobs properties", () => {
  const properties = noteNotionProperties({
    title: "生料带",
    text: "买生料带",
    jobId: "a".repeat(32),
    type: "job",
    needsReview: true,
    draft: true,
    materials: [{ item: "生料带", qty: "1", costAud: 8.5, store: "" }],
    tools: [],
    notes: [],
    todos: [],
  });
  assert.deepEqual(Object.keys(properties), [...notePropertyNames]);
  assert.equal("Status" in properties, false);
  assert.equal("Scheduled Date" in properties, false);
  const job = properties.Job as { rich_text: Array<{ text: { content: string } }> };
  assert.equal(job.rich_text[0]?.text.content, "a".repeat(32));
  assert.equal((properties.Cost as { number: number }).number, 8.5);
  assert.equal((properties.Review as { checkbox: boolean }).checkbox, true);
});

test("skipping the picker suggests one matching job and ignores a tie", () => {
  assert.equal(guessNoteJob("need tape at 12 Smith", sample)?.jobId, "a".repeat(32));
  assert.equal(guessNoteJob("Smith and River", sample), null);
  assert.equal(noteSecretOk("short", "a-long-enough-secret-value"), false);
  assert.equal(noteSecretOk("a-long-enough-secret-value", "a-long-enough-secret-value"), true);
});

test("the note page is its own home screen and is not on the jobs home", () => {
  const home = readFileSync(new URL("../src/components/jobs/home-screen.tsx", import.meta.url), "utf8");
  const page = readFileSync(new URL("../src/app/jobs/note/page.tsx", import.meta.url), "utf8");
  const manifest = readFileSync(new URL("../public/jobs/note/manifest.webmanifest", import.meta.url), "utf8");
  const menu = readFileSync(new URL("../src/lib/content.ts", import.meta.url), "utf8");
  assert.equal(home.includes("/jobs/note"), false);
  assert.equal(home.includes("随手记"), false);
  assert.equal(menu.includes("/jobs/note"), false);
  assert.match(page, /applicationName: "随手记"/);
  assert.match(page, /<Authed>/);
  assert.match(manifest, /"name": "随手记"/);
  assert.match(manifest, /"start_url": "\/jobs\/note"/);
  assert.match(manifest, /"background_color": "#ffffff"/);
  assert.match(manifest, /"theme_color": "#ffffff"/);
  assert.equal(page.includes("NOTE_PREVIEW"), false);
  const icon = readFileSync(new URL("../public/jobs/note/icon-512.png", import.meta.url));
  assert.equal(icon.readUInt32BE(16), 512);
  assert.equal(icon.readUInt32BE(20), 512);
  const corner = pngRgb(icon, 0, 0);
  assert.deepEqual(corner, [255, 255, 255]);
  assert.equal(pngHasNavy(icon), true);
  assert.equal(readFileSync(new URL("../public/jobs/note/icon-192.png", import.meta.url)).readUInt32BE(16), 192);
  assert.equal(readFileSync(new URL("../public/jobs/note/apple-touch-icon.png", import.meta.url)).readUInt32BE(16), 180);
  const screen = readFileSync(new URL("../src/components/jobs/note-screen.tsx", import.meta.url), "utf8");
  assert.match(screen, /h-\[50vh\]/);
  assert.match(screen, /overscrollBehavior = "none"/);
  assert.match(screen, /overscroll-y-contain/);
  assert.match(screen, /重新输入/);
  assert.match(screen, /void submit\(spoken\)/);
  assert.match(screen, /Not job-related/);
  assert.match(screen, /Don't save/);
  assert.match(screen, /View notes/);
  assert.match(screen, /\/jobs\/note\/list/);
  assert.equal(screen.includes("draft: true"), false);
  assert.equal(screen.includes("Kept as a draft."), false);
  const list = readFileSync(new URL("../src/app/jobs/note/list/page.tsx", import.meta.url), "utf8");
  assert.match(list, /<Authed>/);
  assert.match(list, /View notes/);
});

function readNote(input: Partial<ReadNote> & Pick<ReadNote, "id" | "savedAt" | "type">): ReadNote {
  return {
    title: input.title ?? "TEST note",
    jobId: input.jobId ?? "",
    items: input.items ?? { materials: [], tools: [], notes: [], todos: [], text: "TEST note" },
    cost: 0,
    created: input.created ?? "2026-11-30",
    needsReview: false,
    open: false,
    ...input,
  };
}

test("view notes hides drafts, sorts newest first, and filters by kind, week, and address", () => {
  const jobId = "a".repeat(32);
  const jobs = [{ jobId, title: "TEST Smith job", address: "12 Test Street", business: "emoro" as const }];
  const visible = notesForStaff([
    readNote({ id: "old", savedAt: "2026-11-23T01:00:00.000Z", type: "chore", title: "old chore", items: { materials: [], tools: [], notes: [], todos: [], text: "old bins" } }),
    readNote({ id: "draft", savedAt: "2026-11-30T06:00:00.000Z", type: "chore", items: { materials: [], tools: [], notes: [], todos: [], text: "TEST draft", draft: true } }),
    readNote({ id: "job", savedAt: "2026-11-30T05:00:00.000Z", type: "job", jobId, title: "TEST tape", items: { materials: [{ item: "tape", qty: "1", costAud: null, store: "" }], tools: [], notes: [], todos: [], text: "TEST tape" } }),
    readNote({ id: "newer", savedAt: "2026-11-30T07:00:00.000Z", type: "chore", title: "TEST chore", items: { materials: [], tools: [], notes: [], todos: [], text: "TEST chore" } }),
  ]);
  assert.deepEqual(visible.map((note) => note.id), ["newer", "job", "old"]);
  const now = new Date("2026-11-30T06:00:00.000Z");
  assert.deepEqual(filterViewNotes(visible, { kind: "chore", thisWeek: false, query: "", now, jobs }).map((note) => note.id), ["newer", "old"]);
  assert.deepEqual(filterViewNotes(visible, { kind: "all", thisWeek: true, query: "", now, jobs }).map((note) => note.id), ["newer", "job"]);
  assert.deepEqual(filterViewNotes(visible, { kind: "job", thisWeek: false, query: "test street", now, jobs }).map((note) => note.id), ["job"]);
  assert.equal(jobLink(visible[1], jobs)?.href, `/jobs/job/${jobId}?business=emoro`);
  assert.equal(jobLink(visible[0], jobs), null);
});

test("the notes list reads Notion once and reuses the short cache", async () => {
  const previousToken = process.env.NOTION_TOKEN;
  const previousSource = process.env.NOTION_JOB_NOTES_DATA_SOURCE;
  process.env.NOTION_TOKEN = "test-token";
  process.env.NOTION_JOB_NOTES_DATA_SOURCE = "42391037-f9ca-8113-b1ea-000b32047d1e";
  clearJobNoteListCache();
  let calls = 0;
  const fetchImpl: typeof fetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({
      results: [{
        id: "c".repeat(8) + "-cccc-4ccc-8ccc-cccccccccccc",
        created_time: "2026-11-30T05:00:00.000Z",
        properties: {
          Name: { title: [{ plain_text: "TEST tape" }] },
          Job: { rich_text: [{ plain_text: "a".repeat(32) }] },
          Type: { select: { name: "Job" } },
          Items: { rich_text: [{ plain_text: JSON.stringify({ text: "TEST tape", materials: [], tools: [], notes: [], todos: [] }) }] },
          Created: { date: { start: "2026-11-30" } },
        },
      }],
      has_more: false,
    }));
  };
  try {
    const first = await listJobNotes(fetchImpl, 1_000);
    const second = await listJobNotes(fetchImpl, 2_000);
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(calls, 1);
    if (first.ok) assert.equal(first.notes[0]?.title, "TEST tape");
    const later = await listJobNotes(fetchImpl, 40_000);
    assert.equal(later.ok, true);
    assert.equal(calls, 2);
  } finally {
    clearJobNoteListCache();
    if (previousToken === undefined) delete process.env.NOTION_TOKEN;
    else process.env.NOTION_TOKEN = previousToken;
    if (previousSource === undefined) delete process.env.NOTION_JOB_NOTES_DATA_SOURCE;
    else process.env.NOTION_JOB_NOTES_DATA_SOURCE = previousSource;
  }
});

test("a deleted note stays stored and drops out of the staff list", () => {
  const items = { materials: [], tools: [], notes: [], todos: [], text: "TEST bins", deleted: true };
  const visible = notesForStaff([
    readNote({ id: "gone", savedAt: "2026-11-30T07:00:00.000Z", type: "chore", items }),
    readNote({ id: "kept", savedAt: "2026-11-30T06:00:00.000Z", type: "chore" }),
  ]);
  assert.deepEqual(visible.map((note) => note.id), ["kept"]);
  const stored = deletedNoteItems({ materials: [], tools: [], notes: ["bins"], todos: [], text: "TEST bins" });
  assert.equal(stored?.includes('"deleted":true'), true);
  assert.equal(stored?.includes("TEST bins"), true);
});

test("hiding a note patches only that Job Notes page", async () => {
  const previousToken = process.env.NOTION_TOKEN;
  const previousSource = process.env.NOTION_JOB_NOTES_DATA_SOURCE;
  const source = "42391037-f9ca-8113-b1ea-000b32047d1e";
  const id = "c".repeat(32);
  process.env.NOTION_TOKEN = "test-token";
  process.env.NOTION_JOB_NOTES_DATA_SOURCE = source;
  clearJobNoteListCache();
  const calls: Array<{ url: string; method: string; body: string }> = [];
  const page = {
    parent: { type: "data_source_id", data_source_id: source },
    properties: {
      Items: { rich_text: [{ plain_text: JSON.stringify({ text: "TEST bins", materials: [], tools: [], notes: ["bins"], todos: [] }) }] },
    },
  };
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : "" });
    return new Response(JSON.stringify(page), { status: 200 });
  };
  try {
    assert.equal(isJobNotePage({ parent: { database_id: "job-database" } }, source), false);
    const refused = await hideJobNote(id, async (input, init) => {
      calls.push({ url: String(input), method: init?.method ?? "GET", body: "" });
      return new Response(JSON.stringify({ parent: { type: "database_id", database_id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" } }), { status: 200 });
    });
    assert.equal(refused.ok, false);
    assert.equal(calls.some((call) => call.method === "PATCH"), false);
    calls.length = 0;
    const hidden = await hideJobNote(id, fetchImpl);
    assert.equal(hidden.ok, true);
    assert.equal(calls.length, 2);
    assert.equal(calls[0]?.method, "GET");
    assert.equal(calls[1]?.method, "PATCH");
    assert.equal(calls.every((call) => call.url.endsWith(`/pages/${id}`)), true);
    const body = JSON.parse(calls[1]?.body ?? "{}") as { archived?: boolean; properties?: Record<string, unknown> };
    assert.equal(body.archived, undefined);
    assert.deepEqual(Object.keys(body.properties ?? {}), ["Items"]);
    const content = (body.properties?.Items as { rich_text: Array<{ text: { content: string } }> }).rich_text[0]?.text.content ?? "";
    assert.equal(content.includes('"deleted":true'), true);
    assert.equal(content.includes("TEST bins"), true);
  } finally {
    clearJobNoteListCache();
    if (previousToken === undefined) delete process.env.NOTION_TOKEN;
    else process.env.NOTION_TOKEN = previousToken;
    if (previousSource === undefined) delete process.env.NOTION_JOB_NOTES_DATA_SOURCE;
    else process.env.NOTION_JOB_NOTES_DATA_SOURCE = previousSource;
  }
});

test("a note card only opens Delete after a left swipe and a confirm", () => {
  assert.equal(noteSwipeOffset({ dx: -40, open: false }), -40);
  assert.equal(noteSwipeOffset({ dx: 40, open: false }), 0);
  assert.equal(noteSwipeOffset({ dx: -200, open: false }), -88);
  assert.equal(noteSwipeEnd(-50), "open");
  assert.equal(noteSwipeEnd(-20), "closed");
  assert.equal(noteSwipeOffset({ dx: 40, open: true }), -48);
  const screen = readFileSync(new URL("../src/components/jobs/view-notes.tsx", import.meta.url), "utf8");
  const save = readFileSync(new URL("../src/components/jobs/note-screen.tsx", import.meta.url), "utf8");
  assert.match(screen, /Delete this note\?/);
  assert.match(screen, />\s*Delete\s*</);
  assert.match(screen, />\s*Cancel\s*</);
  assert.match(screen, /data-note-later/);
  assert.match(screen, /\/jobs\/api\/notes\/hide/);
  assert.equal(screen.includes("Delay"), false);
  assert.match(save, /Don't save/);
  assert.match(save, /Save/);
});
