import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { siteUrl } from "@/lib/content";
import { thankYouVoucherSentence } from "@/lib/jobs-app/sms";
import { jobFinishStatus, leaveJobStatus, leaveReviewLink, leaveSms, leaveSummary, leaveVoucherCode, leaveVoucherExpiryText, nativeLeaveAllowed, nativeLeaveEnabled } from "@/lib/platform/leave/plan";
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
  assert.equal(done, ["Hi Sam,", "", "The works at 1 Native St, Testville are now complete. Thank you for your cooperation and understanding, and all the best!", "", "- Emoro Building"].join("\n"));
  assert.equal(back, ["Hi Sam,", "", "Emoro Building here. Today's work at 1 Native St, Testville VIC 3108 is done. We will be in touch soon to arrange the next visit. Thank you for your patience.", "", "- Emoro Building"].join("\n"));
  assert.equal(done.includes("voucher"), false);
  assert.equal(done.includes("review:"), false);
  assert.equal(done.includes("Dear Jean"), false);
  assert.equal(leaveReviewLink({ business: "emoro", jobId: "42f91037f9ca8100a6aad3485b787543", address: "1 Native St" }, {}), "");
  const link = leaveReviewLink(
    { business: "emoro", jobId: "42f91037f9ca8100a6aad3485b787543", address: "1 Native St, Testville VIC 3108" },
    { INTERNAL_SESSION_SECRET: "0123456789abcdef" },
  );
  assert.match(link, new RegExp(`^${siteUrl}/rate/.+\\..+$`));
  const linked = leaveSms({
    name: "Sam Tenant",
    brand: "Emoro Building",
    address: "1 Native St, Testville VIC 3108",
    outcome: "complete",
    reviewLink: link,
  });
  assert.equal(linked, ["Hi Sam,", "", "The works at 1 Native St, Testville are now complete. Thank you for your cooperation and understanding, and all the best!", "", "If you were happy with our work, we'd really appreciate a review:", link, "", "- Emoro Building"].join("\n"));
  const returning = leaveSms({
    name: "Sam Tenant",
    brand: "Emporo Plumbing",
    address: "1 Native St, Testville VIC 3108",
    outcome: "return",
    reviewLink: link,
  });
  assert.equal(returning.includes("/rate/"), false);
  assert.equal(linked.includes("Google"), false);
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
  assert.equal(leaveJobStatus("In Progress", "complete"), jobFinishStatus);
  assert.equal(leaveJobStatus("Complete", "complete"), "");
  assert.equal(leaveJobStatus("Invoicing (final)", "complete"), "");
  assert.equal(leaveJobStatus("Return Visit", "return"), "");
  const kept: Record<string, unknown>[] = [];
  const finished = await runNativeLeave({
    business: "emoro",
    jobId: "43591037f9ca81739b02f888c9b84426",
    phones: ["0430016655"],
    env: { PLATFORM_NATIVE_LEAVE: "1" },
    outcome: "complete",
    includeVoucher: true,
    includeReview: true,
    notes: "",
    checklist: "",
    issues: "",
    facts: { ...facts(), status: "Complete", openVisit: { id: "visit-2", number: 2, photos: "" } },
    now,
    query: memoryQuery(),
    patchVisit: async () => true,
    patchJob: async (properties) => {
      kept.push(properties);
      return true;
    },
    comment: async () => true,
  });
  assert.equal(finished.status, 200);
  assert.equal(kept[0]?.Status, undefined);
  assert.ok(kept[0]?.["Completed At"]);
  assert.equal(jobs[0]?.["Completion Emailed"], undefined);
  assert.match(comments[0] ?? "", /Issues found on visit 1/);
  assert.equal(leaveSummary({ visit: 1, outcome: "complete", checklist: "Locked", issues: "Damp ceiling" }).includes("Job complete."), true);
});

test("a real leave shows the SMS link and ticks completion only after the email is queued", async () => {
  const jobs: Record<string, unknown>[] = [];
  const real = await runNativeLeave({
    business: "emoro",
    jobId: "42f91037f9ca8100a6aad3485b787543",
    phones: ["0411111111"],
    env: { PLATFORM_NATIVE_LEAVE: "1", PLATFORM_REAL_LEAVE: "1" },
    outcome: "complete",
    includeVoucher: true,
    notes: "",
    checklist: "",
    issues: "",
    facts: { ...facts(), rework: true },
    now,
    query: memoryQuery(),
    patchVisit: async () => true,
    patchJob: async (properties) => {
      jobs.push(properties);
      return true;
    },
    comment: async () => true,
    queueCompletion: async () => false,
  });
  assert.equal(real.body.ok && real.body.testLeave, false);
  assert.equal(real.body.ok && real.body.voucherCode, "");
  assert.equal(jobs.some((row) => row["Completion Emailed"]), false);
  const queued = await runNativeLeave({
    business: "emoro",
    jobId: "42f91037f9ca8100a6aad3485b787544",
    phones: ["0430016655"],
    env: { PLATFORM_NATIVE_LEAVE: "1", PLATFORM_NATIVE_COMPLETION_EMAIL: "1" },
    outcome: "complete",
    notes: "",
    checklist: "",
    issues: "",
    facts: facts(),
    now,
    query: memoryQuery(),
    patchVisit: async () => true,
    patchJob: async (properties) => {
      jobs.push(properties);
      return true;
    },
    comment: async () => true,
    queueCompletion: async () => true,
  });
  assert.equal(queued.body.ok && queued.body.testLeave, true);
  assert.deepEqual(jobs.at(-1)?.["Completion Emailed"], { checkbox: true });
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

test("review and voucher ticks are independent and both start off", async () => {
  const jobId = "42f91037f9ca8100a6aad3485b787543";
  const env = { PLATFORM_NATIVE_LEAVE: "1", INTERNAL_SESSION_SECRET: "0123456789abcdef" };
  const link = leaveReviewLink({ business: "emoro", jobId, address: "1 Native St, Testville VIC 3108" }, env);
  const voucher = thankYouVoucherSentence(leaveVoucherCode("emoro", jobId), leaveVoucherExpiryText(now));
  const base = "Hi Sam,\n\nThe works at 1 Native St, Testville are now complete. Thank you for your cooperation and understanding, and all the best!";
  const sign = "\n\n- Emoro Building";
  const review = `\n\nIf you were happy with our work, we'd really appreciate a review:\n${link}`;
  const run = (includeReview: boolean, includeVoucher: boolean) => runNativeLeave({
    business: "emoro",
    jobId,
    phones: ["0430016655"],
    env,
    outcome: "complete",
    includeReview,
    includeVoucher,
    notes: "",
    checklist: "",
    issues: "",
    facts: { ...facts(), openVisit: { id: `visit-${includeReview}-${includeVoucher}`, number: 1, photos: "" } },
    now,
    query: memoryQuery(),
    patchVisit: async () => true,
    patchJob: async () => true,
    comment: async () => true,
  });
  const neither = await run(false, false);
  const reviewOnly = await run(true, false);
  const voucherOnly = await run(false, true);
  const both = await run(true, true);
  assert.equal(neither.body.ok && neither.body.sms, `${base}${sign}`);
  assert.equal(reviewOnly.body.ok && reviewOnly.body.sms, `${base}${review}${sign}`);
  assert.equal(voucherOnly.body.ok && voucherOnly.body.sms, `${base}\n\n${voucher}${sign}`);
  assert.equal(both.body.ok && both.body.sms, `${base}${review}\n\n${voucher}${sign}`);
  assert.equal(neither.body.ok && neither.body.reviewLinkConfigured, false);
  assert.equal(reviewOnly.body.ok && reviewOnly.body.reviewLinkConfigured, true);
  assert.equal(voucherOnly.body.ok && voucherOnly.body.voucherCode, "EMB-787543");
  assert.equal(both.body.ok && both.body.voucherCode, "EMB-787543");
  assert.equal(voucher, "As a thank-you, here's a $60 voucher just for you: EMB-787543 (min. spend $150, valid until 7 Mar 2027, T&Cs apply). Mention it when you book your own job with us and we'll take $60 off.");
  const returning = leaveSms({ name: "Sam Tenant", brand: "Emoro Building", address: "1 Native St", outcome: "return", reviewLink: link, voucher });
  assert.equal(returning.includes("/rate/"), false);
  assert.equal(returning.includes("voucher"), false);
  const page = readFileSync(new URL("../src/components/jobs/leave-screen.tsx", import.meta.url), "utf8");
  assert.match(page, /outcome === "complete" \? \([\s\S]*Include \$60 voucher[\s\S]*Include review link/);
  assert.equal(page.includes('defaultChecked'), false);
  assert.equal((page.match(/useState\(false\)/g) ?? []).length >= 2, true);
});
