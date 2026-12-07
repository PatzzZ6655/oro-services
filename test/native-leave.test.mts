import assert from "node:assert/strict";
import test from "node:test";

import { jobFinishStatus, leaveReviewLink, leaveSms, leaveSummary, nativeLeaveAllowed, nativeLeaveEnabled } from "@/lib/platform/leave/plan";
import { runNativeLeave, type LeaveFacts } from "@/lib/platform/leave/run";
import type { Query } from "@/lib/jobs/queries";

const now = new Date("2026-12-07T01:00:00.000Z");

function facts(open = true): LeaveFacts {
  return {
    title: "Test job",
    address: "1 Native St, Testville VIC 3108",
    people: [{ name: "Sam Tenant", phone: "+61430016655", role: "Tenant" }],
    openVisit: open ? { id: "visit-1", number: 1, photos: "https://drive.google.com/drive/folders/abc" } : null,
  };
}

function memoryQuery(): Query {
  const rows = new Map<string, { result: string }>();
  return async <T,>(text: string, params: unknown[] = []): Promise<T[]> => {
    if (text.includes("CREATE TABLE")) return [] as T[];
    if (text.startsWith("INSERT")) {
      const id = String(params[0]);
      if (rows.has(id)) return [] as T[];
      rows.set(id, { result: "" });
      return [{ visit_id: id }] as T[];
    }
    if (text.startsWith("UPDATE")) {
      const row = rows.get(String(params[0]));
      if (row) row.result = String(params[1]);
      return [] as T[];
    }
    if (text.startsWith("SELECT")) {
      const row = rows.get(String(params[0]));
      return [{ result_text: row?.result ?? "" }] as T[];
    }
    return [] as T[];
  };
}

test("native Leave stays off unless the flag is exactly 1 and the phone is the test mobile", () => {
  assert.equal(nativeLeaveEnabled({}), false);
  assert.equal(nativeLeaveEnabled({ PLATFORM_NATIVE_LEAVE: "true" }), false);
  assert.equal(nativeLeaveAllowed(["0430016655"], { PLATFORM_NATIVE_LEAVE: "1" }), true);
  assert.equal(nativeLeaveAllowed(["0411111111"], { PLATFORM_NATIVE_LEAVE: "1" }), false);
});

test("the stored Leave sentences do not add a voucher or a review link", () => {
  const done = leaveSms({ name: "Sam Tenant", brand: "Emoro Building", address: "1 Native St, Testville VIC 3108", outcome: "complete" });
  const back = leaveSms({ name: "Sam Tenant", brand: "Emoro Building", address: "1 Native St, Testville VIC 3108", outcome: "return" });
  assert.equal(done, "Hi Sam, the works at 1 Native St, Testville are now complete. Thank you for your cooperation and understanding, and all the best! - Emoro Building");
  assert.equal(back, "Hi Sam, Emoro Building here. Today's work at 1 Native St, Testville VIC 3108 is done. We will be in touch soon to arrange the next visit. Thank you for your patience. - Emoro Building");
  assert.equal(done.includes("voucher"), false);
  assert.equal(done.includes("Google review"), false);
  assert.equal(done.includes("Dear Jean"), false);
  assert.equal(leaveReviewLink("emoro", { EMORO_REVIEW_LINK: "PASTE_EMORO_GOOGLE_REVIEW_LINK_HERE" }), "");
  assert.equal(leaveReviewLink("emporo", { EMPORO_REVIEW_LINK: "PASTE_EMPORO_GOOGLE_REVIEW_LINK_HERE" }), "");
  const linked = leaveSms({
    name: "Sam Tenant",
    brand: "Emoro Building",
    address: "1 Native St, Testville VIC 3108",
    outcome: "complete",
    reviewLink: "https://g.page/r/emoro-example",
  });
  assert.equal(linked, "Hi Sam, the works at 1 Native St, Testville are now complete. Thank you for your cooperation and understanding, and all the best! If you were happy with our work, we'd really appreciate a Google review: https://g.page/r/emoro-example - Emoro Building");
  const returning = leaveSms({
    name: "Sam Tenant",
    brand: "Emporo Plumbing",
    address: "1 Native St, Testville VIC 3108",
    outcome: "return",
    reviewLink: "https://g.page/r/emporo-example",
  });
  assert.equal(returning.includes("Google review"), false);
  assert.equal(linked.includes("/rate/"), false);
  assert.equal(linked.includes("voucher"), false);
});

test("a complete TEST leave marks the visit and the job, and does not email", async () => {
  const visits: Record<string, unknown>[] = [];
  const jobs: Record<string, unknown>[] = [];
  const comments: string[] = [];
  const result = await runNativeLeave({
    business: "emoro",
    jobId: "42f91037f9ca8100a6aad3485b787543",
    phones: ["0430016655"],
    env: { PLATFORM_NATIVE_LEAVE: "1" },
    outcome: "complete",
    notes: "Replaced the washer",
    checklist: "Locked",
    issues: "Damp ceiling",
    facts: facts(),
    now,
    query: memoryQuery(),
    patchVisit: async (_id, properties) => {
      visits.push(properties);
      return true;
    },
    patchJob: async (properties) => {
      jobs.push(properties);
      return true;
    },
    comment: async (text) => {
      comments.push(text);
      return true;
    },
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.ok && result.body.testLeave, true);
  assert.equal(result.body.ok && result.body.pmEmailedTo, "");
  assert.equal(result.body.ok && result.body.voucherCode, "");
  assert.equal(result.body.ok && result.body.reviewLinkConfigured, false);
  assert.equal(result.body.ok && result.body.sms.includes("Google review"), false);
  assert.deepEqual(visits[0]?.Outcome, { select: { name: "Job complete" } });
  assert.deepEqual(jobs[0]?.Status, { select: { name: jobFinishStatus } });
  assert.deepEqual(jobs[0]?.["Completion Emailed"], { checkbox: true });
  assert.match(comments[0] ?? "", /Issues found on visit 1/);
  assert.equal(leaveSummary({ visit: 1, outcome: "complete", checklist: "Locked", issues: "Damp ceiling" }).includes("Job complete."), true);
});

test("a return visit does not finish the job", async () => {
  let jobPatched = false;
  const visits: Record<string, unknown>[] = [];
  const result = await runNativeLeave({
    business: "emoro",
    jobId: "job-return",
    phones: ["0430016655"],
    env: { PLATFORM_NATIVE_LEAVE: "1" },
    outcome: "return",
    notes: "",
    checklist: "",
    issues: "",
    facts: facts(),
    now,
    query: memoryQuery(),
    patchVisit: async (_id, properties) => {
      visits.push(properties);
      return true;
    },
    patchJob: async () => {
      jobPatched = true;
      return true;
    },
    comment: async () => true,
  });
  assert.equal(result.body.ok && result.body.outcome, "return");
  assert.equal(result.body.ok && result.body.sms.includes("Google review"), false);
  assert.deepEqual(visits[0]?.Outcome, { select: { name: "Return visit needed" } });
  assert.equal(jobPatched, false);
});

test("a second press does not write the visit again", async () => {
  let writes = 0;
  const query = memoryQuery();
  const input = {
    business: "emoro" as const,
    jobId: "job-twice",
    phones: ["0430016655"],
    env: { PLATFORM_NATIVE_LEAVE: "1" },
    outcome: "complete" as const,
    notes: "",
    checklist: "",
    issues: "",
    facts: facts(),
    now,
    query,
    patchVisit: async () => {
      writes += 1;
      return true;
    },
    patchJob: async () => true,
    comment: async () => true,
  };
  const first = await runNativeLeave(input);
  const second = await runNativeLeave(input);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(writes, 1);
});

test("no open visit writes nothing", async () => {
  let wrote = false;
  const result = await runNativeLeave({
    business: "emoro",
    jobId: "job-none",
    phones: ["0430016655"],
    env: { PLATFORM_NATIVE_LEAVE: "1" },
    outcome: "complete",
    notes: "",
    checklist: "",
    issues: "",
    facts: facts(false),
    now,
    query: memoryQuery(),
    patchVisit: async () => {
      wrote = true;
      return true;
    },
    patchJob: async () => {
      wrote = true;
      return true;
    },
    comment: async () => true,
  });
  assert.equal(result.status, 409);
  assert.equal(wrote, false);
});

test("a complete TEST leave adds the Google review clause only when the company link is real", async () => {
  const result = await runNativeLeave({
    business: "emporo",
    jobId: "job-review",
    phones: ["0430016655"],
    env: { PLATFORM_NATIVE_LEAVE: "1", EMPORO_REVIEW_LINK: "https://g.page/r/emporo-example" },
    outcome: "complete",
    notes: "",
    checklist: "",
    issues: "",
    facts: facts(),
    now,
    query: memoryQuery(),
    patchVisit: async () => true,
    patchJob: async () => true,
    comment: async () => true,
  });
  assert.equal(result.body.ok && result.body.reviewLinkConfigured, true);
  assert.equal(
    result.body.ok && result.body.sms,
    "Hi Sam, the works at 1 Native St, Testville are now complete. Thank you for your cooperation and understanding, and all the best! If you were happy with our work, we'd really appreciate a Google review: https://g.page/r/emporo-example - Emporo Plumbing",
  );
  assert.equal(result.body.ok && result.body.pmEmailedTo, "");
});
