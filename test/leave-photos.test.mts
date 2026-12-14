import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { Query } from "@/lib/jobs/queries";
import { runNativeLeave, type LeaveFacts } from "@/lib/platform/leave/run";
import {
  createLeavePhotoFolder,
  ensureLeavePhotoFolder,
  leavePhotoFileName,
  leavePhotoFolderId,
  leavePhotoFolderName,
  leavePhotoNote,
  leavePhotoRoot,
  nativeLeavePhotosAllowed,
  saveLeavePhotos,
} from "@/lib/platform/drive/leave-photos";

const jobId = "42f91037-f9ca-8100-a6aa-d3485b787543";
const title = "Test_ 99 Native Test St, Testville _TEST native new job check, ignore";
const now = new Date("2026-12-08T21:30:00.000Z");

test("leave photos stay off unless the flag is on and the phone is the test mobile", () => {
  assert.equal(nativeLeavePhotosAllowed({}, ["0430016655"]), false);
  assert.equal(nativeLeavePhotosAllowed({ PLATFORM_NATIVE_LEAVE_PHOTOS: "1" }, ["0412345678"]), false);
  assert.equal(nativeLeavePhotosAllowed({ PLATFORM_NATIVE_LEAVE_PHOTOS: "1" }, ["0430016655"]), true);
});

test("the folder and file names match Make", () => {
  assert.equal(leavePhotoFolderName(jobId, title), `[42f91037] ${title}`);
  assert.equal(leavePhotoFileName("20261209", 2, 1, "washer.jpg"), "20261209_V2_1_washer.jpg");
  assert.equal(leavePhotoFolderId("https://drive.google.com/drive/folders/folder-9"), "folder-9");
  assert.equal(leavePhotoFolderId(""), "");
  assert.equal(leavePhotoRoot.emoro, "1t0M1PR8-L4nnaoRyZP-GtmY26_tgIsR0");
  assert.equal(leavePhotoRoot.emporo, "1Q95QQ7YyFqor1gbpqTqmrXvAV5iBnM2x");
  const sql = readFileSync(new URL("../db/migrations/035_leave_photo_links.sql", import.meta.url), "utf8");
  assert.match(sql, /photo_links/);
  assert.match(sql, /br-soft-paper-a7pdzxfd/);
  assert.match(sql, /br-dry-field-a79cq56f/);
});

test("an existing visit folder is used and nothing is created or moved", async () => {
  const calls: { url: string; method: string }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET" });
    assert.equal(url.includes("addParents"), false);
    assert.equal(init?.method === "PATCH", false);
    return new Response(JSON.stringify({ id: "file-1", parents: ["folder-9"] }), { status: 200 });
  };
  const saved = await saveLeavePhotos({
    token: "access",
    business: "emoro",
    jobId,
    title,
    visit: 2,
    existingFolderUrl: "https://drive.google.com/drive/folders/folder-9",
    files: [{ name: "washer.jpg", mime: "image/jpeg", bytes: Uint8Array.from([1, 2, 3]) }],
    now,
    fetchImpl,
  });
  assert.equal(saved.created, false);
  assert.equal(saved.folderId, "folder-9");
  assert.deepEqual(saved.links, ["https://drive.google.com/file/d/file-1/view"]);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /uploadType=multipart/);
  assert.equal(calls[0].method, "POST");
});

test("a missing folder is created under Job Photos with Make's name", async () => {
  const calls: { url: string; method: string; body: string }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = typeof init?.body === "string" ? init.body : "";
    calls.push({ url, method: init?.method ?? "GET", body });
    if (url.includes("uploadType=multipart")) return new Response(JSON.stringify({ id: "file-2", parents: ["made-1"] }), { status: 200 });
    if (url.includes("/permissions")) return new Response("{}", { status: 200 });
    if (init?.method === "POST") return new Response(JSON.stringify({ id: "made-1", parents: [leavePhotoRoot.emoro] }), { status: 200 });
    return new Response(JSON.stringify({ files: [] }), { status: 200 });
  };
  const saved = await saveLeavePhotos({
    token: "access",
    business: "emoro",
    jobId,
    title,
    visit: 1,
    existingFolderUrl: "",
    files: [{ name: "a.jpg", mime: "image/jpeg", bytes: Uint8Array.from([4]) }],
    now,
    fetchImpl,
  });
  assert.equal(saved.created, true);
  assert.equal(saved.folderId, "made-1");
  const created = calls.find((call) => call.method === "POST" && call.url.includes("/drive/v3/files?"));
  const body = JSON.parse(created?.body ?? "{}") as { name?: string; parents?: string[] };
  assert.equal(body.name, leavePhotoFolderName(jobId, title));
  assert.deepEqual(body.parents, [leavePhotoRoot.emoro]);
  assert.equal(calls.some((call) => call.method === "PATCH"), false);
});

test("a folder that comes back in another parent is refused", async () => {
  const fetchImpl: typeof fetch = async () => new Response(JSON.stringify({ id: "made-1", parents: ["somewhere-else"] }), { status: 200 });
  const id = await createLeavePhotoFolder({ token: "access", parentId: leavePhotoRoot.emporo, name: "[abc] Job", fetchImpl });
  assert.equal(id, "");
});

function memoryQuery(): Query {
  const rows = new Map<string, { result: string; links: string }>();
  return async <T,>(text: string, params: unknown[] = []): Promise<T[]> => {
    if (text.includes("CREATE") || text.includes("ALTER")) return [] as T[];
    if (text.startsWith("INSERT")) {
      rows.set(String(params[0]), { result: "", links: "" });
      return [{ visit_id: String(params[0]) }] as T[];
    }
    if (text.includes("photo_links")) {
      const row = rows.get(String(params[0]));
      if (row) row.links = String(params[1]);
      return [] as T[];
    }
    if (text.startsWith("UPDATE")) {
      const row = rows.get(String(params[0]));
      if (row) row.result = String(params[1]);
      return [] as T[];
    }
    return [] as T[];
  };
}

test("a TEST leave stores the photo links and notes Notion without sending", async () => {
  const comments: string[] = [];
  const patches: Record<string, unknown>[] = [];
  const facts: LeaveFacts = {
    title,
    address: "99 Native Test St, Testville",
    people: [{ name: "Test Native", phone: "+61430016655", role: "Tenant" }],
    openVisit: { id: "visit-2", number: 2, photos: "" },
  };
  const result = await runNativeLeave({
    business: "emoro",
    jobId,
    phones: ["0430016655"],
    env: { PLATFORM_NATIVE_LEAVE: "1", PLATFORM_NATIVE_LEAVE_PHOTOS: "1" },
    outcome: "return",
    notes: "",
    checklist: "",
    issues: "",
    photos: [{ name: "washer.jpg", mime: "image/jpeg", bytes: Uint8Array.from([1]) }],
    savePhotos: async () => ({ folderUrl: "https://drive.google.com/drive/folders/made-1", links: ["https://drive.google.com/file/d/file-1/view"] }),
    facts,
    now,
    query: memoryQuery(),
    patchVisit: async (_id, properties) => {
      patches.push(properties);
      return true;
    },
    patchJob: async () => true,
    comment: async (text) => {
      comments.push(text);
      return true;
    },
  });
  assert.equal(result.body.ok, true);
  if (result.body.ok) {
    assert.equal(result.body.driveLink, "https://drive.google.com/drive/folders/made-1");
    assert.equal(result.body.sms.includes("@"), false);
  }
  assert.deepEqual(comments, [leavePhotoNote(2, ["https://drive.google.com/file/d/file-1/view"])]);
  assert.equal(patches.some((row) => JSON.stringify(row).includes("made-1")), true);
});

test("skip, on-site photos, then leave create one Make folder and set the Photos link", async () => {
  let creates = 0;
  let folder = "";
  const name = leavePhotoFolderName(jobId, title);
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "PATCH") return new Response("{}", { status: 200 });
    if (url.includes("/permissions")) return new Response("{}", { status: 200 });
    if (method === "POST") {
      creates += 1;
      folder = "made-once";
      return new Response(JSON.stringify({ id: folder, parents: [leavePhotoRoot.emoro] }), { status: 200 });
    }
    return new Response(JSON.stringify({ files: folder ? [{ id: folder, name }] : [] }), { status: 200 });
  };
  const skip = await ensureLeavePhotoFolder({ token: "access", business: "emoro", jobId, title, fetchImpl });
  const photos = await ensureLeavePhotoFolder({ token: "access", business: "emoro", jobId, title, fetchImpl });
  const leave = await ensureLeavePhotoFolder({ token: "access", business: "emoro", jobId, title, fetchImpl });
  assert.equal(creates, 1);
  assert.equal(skip.created, true);
  assert.equal(photos.created, false);
  assert.equal(leave.created, false);
  assert.equal(skip.folderId, "made-once");
  assert.equal(photos.folderUrl, skip.folderUrl);
  assert.equal(leave.folderUrl, skip.folderUrl);
  assert.equal(skip.folderUrl, "https://drive.google.com/drive/folders/made-once");
  const departRoute = readFileSync(new URL("../src/app/jobs/api/depart/route.ts", import.meta.url), "utf8");
  const depart = readFileSync(new URL("../src/lib/platform/depart/run.ts", import.meta.url), "utf8");
  const skipSource = readFileSync(new URL("../src/lib/jobs-app/open-departure.ts", import.meta.url), "utf8");
  const upload = readFileSync(new URL("../src/app/jobs/api/photos/upload/route.ts", import.meta.url), "utf8");
  const leaveRun = readFileSync(new URL("../src/lib/platform/leave/run.ts", import.meta.url), "utf8");
  assert.match(departRoute, /ensureVisitPhotoFolder/);
  assert.match(depart, /ensureLeavePhotoFolder/);
  assert.match(depart, /ensureVisitPhotoFolder/);
  assert.match(skipSource, /ensureVisitPhotoFolder/);
  assert.match(upload, /ensureVisitPhotoFolder/);
  assert.match(leaveRun, /ensureVisitPhotoFolder/);
  assert.match(leaveRun, /openVisit: \{ id: linked\.visitId/);
});
