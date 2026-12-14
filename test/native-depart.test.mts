import assert from "node:assert/strict";
import test from "node:test";

import { departAsksKind, departNextStatus, departPhone, departRepeat, departSms, nativeDepartAllowed, nativeDepartEnabled } from "@/lib/platform/depart/plan";
import { runNativeDepart, type DepartFacts } from "@/lib/platform/depart/run";
import type { Query } from "@/lib/jobs/queries";

const now = new Date("2026-12-07T01:00:00.000Z");

function facts(status: string, latest: DepartFacts["latest"] = null): DepartFacts {
  return {
    title: "Test_ 1 Native St, Testville _Leak",
    address: "1 Native St, Testville",
    status,
    people: [
      { name: "Sam Tenant", phone: "0430016655", role: "Tenant", createdAt: "2026-12-01T00:00:00Z" },
      { name: "Neighbour Ned", phone: "0400111222", role: "Neighbour", createdAt: "2026-12-01T00:00:01Z" },
    ],
    latest,
  };
}

function memoryQuery(): Query {
  const rows = new Map<string, { at: string; notion: string; result: string }>();
  return async <T,>(text: string, params: unknown[] = []): Promise<T[]> => {
    if (text.includes("CREATE TABLE")) return [] as T[];
    if (text.startsWith("INSERT")) {
      const jobId = String(params[0]);
      const at = String(params[2]);
      const existing = rows.get(jobId);
      if (existing && !text.includes("reopen") && Date.parse(at) - Date.parse(existing.at) < 120_000) return [] as T[];
      rows.set(jobId, { at, notion: "", result: "" });
      return [{ job_id: jobId }] as T[];
    }
    if (text.includes("notion_visit_id = $2, result_text")) {
      const row = rows.get(String(params[0]));
      if (row) {
        row.notion = String(params[1]);
        row.result = String(params[2]);
      }
      return [] as T[];
    }
    if (text.includes("2000-01-01")) {
      const row = rows.get(String(params[0]));
      if (row && !row.notion) row.at = "2000-01-01T00:00:00.000Z";
      return [] as T[];
    }
    if (text.startsWith("SELECT")) {
      const row = rows.get(String(params[0]));
      return (row ? [{ result_text: row.result }] : []) as T[];
    }
    return [] as T[];
  };
}

test("native Depart stays off unless the flag is exactly 1 and the phone is the test mobile", () => {
  assert.equal(nativeDepartEnabled({}), false);
  assert.equal(nativeDepartEnabled({ PLATFORM_NATIVE_DEPART: "true" }), false);
  assert.equal(nativeDepartAllowed(["0430016655"], { PLATFORM_NATIVE_DEPART: "1" }), true);
  assert.equal(nativeDepartAllowed(["0400000000"], { PLATFORM_NATIVE_DEPART: "1" }), false);
  assert.equal(departPhone("0430016655"), "+61430016655");
  assert.equal(departPhone("0400000000"), "");
});

test("the stored Depart sentences are unchanged", () => {
  const repair = departSms({ name: "Sam Tenant", brand: "Emoro Building", address: "1 Native St, Testville", visit: 1, status: "New Work Order" });
  const quoting = departSms({ name: "Sam Tenant", brand: "Emoro Building", address: "1 Native St, Testville", visit: 1, status: "Quoting (Scheduled)" });
  const again = departSms({ name: "Sam Tenant", brand: "Emoro Building", address: "1 Native St, Testville", visit: 2, status: "In Progress" });
  assert.equal(repair, ["Hi Sam,", "", "This is Emoro Building. Your repair job at 1 Native St, Testville is up next on our schedule today, and we'll visit you shortly. Thank you.", "", "- Emoro Building"].join("\n"));
  assert.equal(quoting, ["Hi Sam,", "", "This is Emoro Building. We're heading to 1 Native St, Testville next to inspect and quote the job, and we'll be with you shortly. Thank you.", "", "- Emoro Building"].join("\n"));
  assert.equal(again, ["Hi Sam,", "", "This is Emoro Building. Your job at 1 Native St, Testville is up next on our schedule today, and we'll be back shortly to continue the work. Thank you.", "", "- Emoro Building"].join("\n"));
  assert.equal(repair.toLowerCase().includes("on the way"), false);
  assert.equal(departNextStatus(1, "New Work Order"), null);
  assert.equal(departNextStatus(1, "New Work Order", "repair"), "In Progress");
  assert.equal(departNextStatus(1, "New Work Order", "quote"), "Quoting");
  assert.equal(departAsksKind(1, "Quoting (Scheduled)"), true);
  assert.equal(departAsksKind(2, "Quoting"), true);
  assert.equal(departAsksKind(2, "In Progress"), false);
  assert.equal(departAsksKind(3, "Aftercare"), false);
  assert.equal(departNextStatus(1, "Quoting", "repair"), "In Progress");
  assert.equal(departNextStatus(2, "Quoting (Scheduled)", "repair"), "In Progress");
  assert.equal(departNextStatus(2, "Quoting (Scheduled)", "quote"), null);
  const laterRepair = departSms({ name: "Sam Tenant", brand: "Emoro Building", address: "1 Native St, Testville", visit: 2, status: "Quoting", kind: "repair" });
  const laterQuote = departSms({ name: "Sam Tenant", brand: "Emoro Building", address: "1 Native St, Testville", visit: 2, status: "Quoting", kind: "quote" });
  assert.equal(laterRepair, again);
  assert.equal(laterQuote, quoting);
  assert.equal(departNextStatus(1, "Aftercare (Scheduled)"), null);
  assert.equal(departNextStatus(1, "Complete", "repair"), null);
  assert.equal(departNextStatus(2, "Invoicing (final)", "repair"), null);
  assert.equal(departAsksKind(1, "Complete"), false);
  assert.equal(departAsksKind(2, "Invoicing (final)"), false);
  assert.equal(departNextStatus(1, "In Progress (Scheduled)"), null);
  assert.equal(departNextStatus(1, "Quote (Approved)"), null);
  assert.equal(departNextStatus(1, "Quote (Approved)", "quote"), "Quoting");
  assert.equal(departNextStatus(2, "New Work Order"), null);
});

test("a TEST repair depart writes the visit and In Progress, and does not text or email anyone", async () => {
  const created: Record<string, unknown>[] = [];
  const patched: Record<string, unknown>[] = [];
  const result = await runNativeDepart({
    business: "emoro",
    jobId: "42f91037f9ca8100a6aad3485b787543",
    phones: ["0430016655"],
    env: { PLATFORM_NATIVE_DEPART: "1" },
    kind: "repair",
    facts: facts("Contacting Tenant 1"),
    now,
    query: memoryQuery(),
    writeVisit: async (properties) => {
      created.push(properties);
      return "visit-1";
    },
    patchJob: async (properties) => {
      patched.push(properties);
      return true;
    },
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.ok && result.body.sms, departSms({ name: "Sam Tenant", brand: "Emoro Building", address: "1 Native St, Testville", visit: 1, status: "Contacting Tenant 1" }));
  assert.equal(result.body.ok && result.body.contacts.length, 1);
  assert.equal(result.body.ok && result.body.contacts[0]?.phone, "+61430016655");
  assert.equal(JSON.stringify(result.body).includes("0400111222"), false);
  const visit = created[0] ?? {};
  assert.match(JSON.stringify(visit.Visit), /– Visit 1/);
  assert.deepEqual(patched[0]?.Status, { select: { name: "In Progress" } });
  assert.equal("Email" in (patched[0] ?? {}), false);
});

test("a quoting job asks on a later visit, and repair moves it to In Progress", async () => {
  let wrote = false;
  const waiting = await runNativeDepart({
    business: "emoro",
    jobId: "job-quote",
    phones: ["0430016655"],
    env: { PLATFORM_NATIVE_DEPART: "1" },
    facts: facts("Quoting (Scheduled)", { id: "visit-1", number: 1, departedAt: "2026-12-01T00:00:00+11:00", photos: "" }),
    now,
    query: memoryQuery(),
    writeVisit: async () => {
      wrote = true;
      return "visit-q";
    },
    patchJob: async () => {
      wrote = true;
      return true;
    },
  });
  assert.equal(waiting.status, 409);
  assert.equal(wrote, false);
  const open = facts("Quoting (Scheduled)", { id: "visit-1", number: 1, departedAt: "2026-12-01T00:00:00+11:00", photos: "" });
  const left = { ...open, latest: { ...open.latest!, leftAt: "2026-12-07T01:20:00+11:00" } };
  const patched: Record<string, unknown>[] = [];
  const repaired = await runNativeDepart({
    business: "emoro",
    jobId: "job-quote",
    phones: ["0430016655"],
    env: { PLATFORM_NATIVE_DEPART: "1" },
    kind: "repair",
    facts: left,
    now,
    query: memoryQuery(),
    writeVisit: async () => "visit-q",
    patchJob: async (properties) => {
      patched.push(properties);
      return true;
    },
  });
  assert.equal(repaired.body.ok && repaired.body.sms.includes("we'll be back shortly to continue the work"), true);
  assert.deepEqual(patched[0]?.Status, { select: { name: "In Progress" } });
  const kept: Record<string, unknown>[] = [];
  const quoted = await runNativeDepart({
    business: "emoro",
    jobId: "job-quote-keep",
    phones: ["0430016655"],
    env: { PLATFORM_NATIVE_DEPART: "1" },
    kind: "quote",
    facts: left,
    now,
    query: memoryQuery(),
    writeVisit: async () => "visit-keep",
    patchJob: async (properties) => {
      kept.push(properties);
      return true;
    },
  });
  assert.equal(quoted.body.ok && quoted.body.sms.includes("next to inspect and quote the job"), true);
  assert.equal("Status" in (kept[0] ?? {}), false);
});

test("the first visit creates the photo folder and stores its link", async () => {
  const visits: Record<string, unknown>[] = [];
  const result = await runNativeDepart({
    business: "emoro",
    jobId: "42f91037-f9ca-8100-a6aa-d3485b787543",
    phones: ["0411111111"],
    env: { PLATFORM_NATIVE_DEPART: "1", PLATFORM_REAL_DEPART: "1" },
    kind: "repair",
    facts: facts("New Work Order"),
    now,
    query: memoryQuery(),
    writeVisit: async () => "visit-1",
    patchJob: async () => true,
    patchVisit: async (_id, properties) => {
      visits.push(properties);
      return true;
    },
    ensurePhotoFolder: async () => "https://drive.google.com/drive/folders/folder-1",
  });
  assert.equal(result.body.ok && result.body.visit, "1");
  assert.deepEqual(visits[0]?.Photos, { url: "https://drive.google.com/drive/folders/folder-1" });
});

test("a second press inside two minutes does not create another visit", async () => {
  let writes = 0;
  const query = memoryQuery();
  const first = await runNativeDepart({
    business: "emoro",
    jobId: "job-repeat",
    phones: ["+61430016655"],
    env: { PLATFORM_NATIVE_DEPART: "1" },
    kind: "repair",
    facts: facts("New Work Order"),
    now,
    query,
    writeVisit: async () => {
      writes += 1;
      return "visit-a";
    },
    patchJob: async () => true,
  });
  assert.equal(first.body.ok && first.body.visit, "1");
  const stamp = first.body.ok ? first.body.departedAt : "";
  const second = await runNativeDepart({
    business: "emoro",
    jobId: "job-repeat",
    phones: ["0430016655"],
    env: { PLATFORM_NATIVE_DEPART: "1" },
    facts: facts("In Progress", { id: "visit-a", number: 1, departedAt: stamp, photos: "" }),
    now: new Date(now.getTime() + 30_000),
    query,
    writeVisit: async () => {
      writes += 1;
      return "visit-b";
    },
    patchJob: async () => true,
  });
  assert.equal(writes, 1);
  assert.equal(second.status, 409);
  assert.equal(second.body.ok, false);
  assert.match(second.body.ok ? "" : second.body.message, /Already departed at/);
  const later = await runNativeDepart({
    business: "emoro",
    jobId: "job-repeat",
    phones: ["0430016655"],
    env: { PLATFORM_NATIVE_DEPART: "1" },
    facts: facts("In Progress", { id: "visit-a", number: 1, departedAt: stamp, photos: "" }),
    now: new Date(now.getTime() + 10 * 60_000),
    query,
    writeVisit: async () => {
      writes += 1;
      return "visit-c";
    },
    patchJob: async () => true,
  });
  assert.equal(writes, 1);
  assert.equal(later.status, 409);
  assert.equal(departRepeat(stamp, new Date(now.getTime() + 30_000)), true);
  assert.equal(departRepeat(stamp, new Date(now.getTime() + 30_000), "2026-12-07T01:10:00+11:00"), false);
  const returned = await runNativeDepart({
    business: "emoro",
    jobId: "job-repeat",
    phones: ["0430016655"],
    env: { PLATFORM_NATIVE_DEPART: "1" },
    facts: facts("In Progress", { id: "visit-a", number: 1, departedAt: stamp, leftAt: "2026-12-07T01:20:00+11:00", photos: "" }),
    now: new Date(now.getTime() + 30_000),
    query,
    writeVisit: async () => {
      writes += 1;
      return "visit-b";
    },
    patchJob: async () => true,
  });
  assert.equal(writes, 2);
  assert.equal(returned.body.ok && returned.body.visit, "2");
});

test("a first visit waits for repair or inspect and quote", async () => {
  let wrote = false;
  const waiting = await runNativeDepart({
    business: "emoro",
    jobId: "job-ask",
    phones: ["0430016655"],
    env: { PLATFORM_NATIVE_DEPART: "1" },
    facts: facts("New Work Order"),
    now,
    query: memoryQuery(),
    writeVisit: async () => {
      wrote = true;
      return "x";
    },
    patchJob: async () => {
      wrote = true;
      return true;
    },
  });
  assert.equal(waiting.status, 409);
  assert.equal(waiting.body.ok, false);
  if (waiting.body.ok) return;
  assert.equal(waiting.body.error, "need_depart_kind");
  assert.equal(wrote, false);
  const patched: Record<string, unknown>[] = [];
  const quoted = await runNativeDepart({
    business: "emoro",
    jobId: "job-ask",
    phones: ["0430016655"],
    env: { PLATFORM_NATIVE_DEPART: "1" },
    kind: "quote",
    facts: facts("Scheduled"),
    now,
    query: memoryQuery(),
    writeVisit: async () => "visit-quote",
    patchJob: async (properties) => {
      patched.push(properties);
      return true;
    },
  });
  assert.equal(quoted.body.ok && quoted.body.sms.includes("next to inspect and quote the job"), true);
  assert.deepEqual(patched[0]?.Status, { select: { name: "Quoting" } });
});

test("a real phone is refused before any write", async () => {
  let wrote = false;
  const result = await runNativeDepart({
    business: "emoro",
    jobId: "job-real",
    phones: ["0411111111"],
    env: { PLATFORM_NATIVE_DEPART: "1" },
    facts: facts("New Work Order"),
    now,
    query: memoryQuery(),
    writeVisit: async () => {
      wrote = true;
      return "x";
    },
    patchJob: async () => {
      wrote = true;
      return true;
    },
  });
  assert.equal(result.status, 403);
  assert.equal(wrote, false);
});
