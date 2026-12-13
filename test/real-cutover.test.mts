import assert from "node:assert/strict";
import test from "node:test";

import { mergeTodayRows, todayJobsFromRows, type TodayRow } from "@/lib/jobs-app/jobs-today";
import { highestInvoiceSequence, highestTestInvoiceSequence, nextRealInvoiceNumber } from "@/lib/platform/billing/invoice-number";
import { notionInvoiceDeskState } from "@/lib/platform/invoices/sent-status";
import { nativeCompletionAllowed } from "@/lib/platform/completion/plan";
import { queueCompletionEmail, type CompletionMail } from "@/lib/platform/completion/run";
import { introMail, introNotionPayload, nativeIntroAllowed } from "@/lib/platform/intro/plan";
import { nativeDepartAllowed } from "@/lib/platform/depart/plan";
import { nativeLeaveAllowed } from "@/lib/platform/leave/plan";
import { nativeLeavePhotosAllowed } from "@/lib/platform/drive/leave-photos";
import { nativeNewJobAllowed } from "@/lib/platform/native-job/plan";
import { nativePmReviewAllowed } from "@/lib/platform/pm-review/plan";
import { placePmReview, type PmReviewMail } from "@/lib/platform/pm-review/run";
import { nativeQuoteWordAllowed } from "@/lib/platform/drive/quote-word";
import { nativeVouchersAllowed } from "@/lib/platform/vouchers/plan";
import { readNotionInvoiceDoc } from "@/lib/platform/invoices/doc-source";
import { copySyncSchedule } from "@/lib/platform/parallel/report";
import { docIdToUse, realMailTo, realSwitchOn, realSwitches, schedulePmCc } from "@/lib/platform/real-switch";
import type { Query } from "@/lib/jobs/queries";

const realOff = {
  PLATFORM_NATIVE_JOBS_TODAY: "1",
  PLATFORM_NATIVE_QUOTE_DECISION: "1",
  PLATFORM_NATIVE_VARIATION: "1",
  PLATFORM_NATIVE_QUOTE_WORD: "1",
  PLATFORM_NATIVE_DEPART: "1",
  PLATFORM_NATIVE_LEAVE: "1",
  PLATFORM_NATIVE_LEAVE_PHOTOS: "1",
  PLATFORM_NATIVE_INTRO: "1",
  PLATFORM_NATIVE_COMPLETION_EMAIL: "1",
  PLATFORM_NATIVE_PM_REVIEW_EMAIL: "1",
  PLATFORM_NATIVE_NEW_JOB: "1",
  PLATFORM_NATIVE_VOUCHERS: "1",
};

test("every real switch is off unless it is exactly 1, and the live automation flags are not read", () => {
  assert.deepEqual(Object.values(realSwitches), [
    "PLATFORM_REAL_JOBS_TODAY",
    "PLATFORM_REAL_QUOTE_DECISION",
    "PLATFORM_REAL_VARIATION",
    "PLATFORM_REAL_QUOTE_WORD",
    "PLATFORM_REAL_DEPART",
    "PLATFORM_REAL_LEAVE",
    "PLATFORM_REAL_INTRO",
    "PLATFORM_REAL_COMPLETION_EMAIL",
    "PLATFORM_REAL_PM_REVIEW_EMAIL",
    "PLATFORM_REAL_NEW_JOB",
    "PLATFORM_REAL_VOUCHERS",
    "PLATFORM_REAL_CALENDAR",
  ]);
  for (const name of Object.keys(realSwitches) as (keyof typeof realSwitches)[]) {
    assert.equal(realSwitchOn({}, name), false);
    assert.equal(realSwitchOn({ [realSwitches[name]]: "true", PLATFORM_AUTOMATION_LIVE: "1", PLATFORM_TEST_ONLY_JOBS: "0" }, name), false);
    assert.equal(realSwitchOn({ [realSwitches[name]]: "1" }, name), true);
  }
  assert.equal(nativeIntroAllowed(["0411111111"], realOff), false);
  assert.equal(nativeIntroAllowed(["0430016655"], realOff), true);
  assert.equal(nativeIntroAllowed(["0411111111"], { ...realOff, PLATFORM_REAL_INTRO: "1" }), true);
  assert.equal(nativeDepartAllowed(["0411111111"], { ...realOff, PLATFORM_REAL_DEPART: "1" }), true);
  assert.equal(nativeLeaveAllowed(["0411111111"], { ...realOff, PLATFORM_REAL_LEAVE: "1" }), true);
  assert.equal(nativeLeavePhotosAllowed({ ...realOff, PLATFORM_REAL_LEAVE: "1" }, ["0411111111"]), true);
  assert.equal(nativeLeavePhotosAllowed({ PLATFORM_REAL_LEAVE: "1" }, ["0411111111"]), false);
  assert.equal(nativeQuoteWordAllowed({ ...realOff, PLATFORM_REAL_QUOTE_WORD: "1" }, ["0411111111"]), true);
  assert.equal(nativeVouchersAllowed(["0411111111"], { ...realOff, PLATFORM_REAL_VOUCHERS: "1" }), true);
  assert.equal(nativeCompletionAllowed(["0411111111"], { ...realOff, PLATFORM_REAL_COMPLETION_EMAIL: "1" }), true);
  assert.equal(nativePmReviewAllowed(["0411111111"], { ...realOff, PLATFORM_REAL_PM_REVIEW_EMAIL: "1" }), true);
  const realForm = new FormData();
  realForm.set("phone", "0411111111");
  assert.equal(nativeNewJobAllowed(realForm, { ...realOff, PLATFORM_REAL_NEW_JOB: "1" }), true);
  assert.equal(nativeNewJobAllowed(realForm, realOff), false);
});

test("a real intro goes to the tenants with no time and no property-manager copy, and a test job stays on the test inbox", () => {
  const testMail = introMail({ testJob: true, real: true, emails: ["tenant@example.com"] });
  assert.equal(testMail.toAddress, "zhuyubskl@gmail.com");
  assert.equal(testMail.testMode, true);
  const real = introMail({ testJob: false, real: true, emails: ["Ada@example.com", "ada@example.com", "lee@example.com"] });
  assert.equal(real.toAddress, "ada@example.com, lee@example.com");
  assert.equal(real.testMode, false);
  const payload = JSON.parse(introNotionPayload({
    business: "emoro",
    jobId: "job",
    address: "1 Hopetoun St",
    pmAgency: "Agency",
    desc: "Leak",
    subject: "Repair Request",
    body: "Hi Ada,\n\nOur tradie will be in touch soon.",
    name: "Ada Tenant",
    stamp: "now",
    toAddress: real.toAddress,
    testMode: false,
  })) as { testMode: boolean; ccPm: string; pmEmail: string; tenants: { email: string }[]; body: string };
  assert.equal(payload.testMode, false);
  assert.equal(payload.ccPm, "0");
  assert.equal(payload.pmEmail, "");
  assert.equal(payload.tenants[0]?.email, "ada@example.com, lee@example.com");
  assert.equal(payload.body.includes("around"), false);
  assert.equal(schedulePmCc("created", "pm@agency.com"), "pm@agency.com");
  assert.equal(schedulePmCc("updated", "pm@agency.com"), "");
  assert.equal(realMailTo({ testJob: false, real: false, addresses: ["tenant@example.com"], testInbox: "zhuyubskl@gmail.com" }), "zhuyubskl@gmail.com");
});

test("a real completion email is tenant-only, and a real property-manager letter uses the customer email", async () => {
  const sent: CompletionMail[] = [];
  const saved = new Map<string, { status: string; to: string }>();
  const query = (async (text: string, params: unknown[] = []) => {
    if (text.startsWith("INSERT")) {
      saved.set(String(params[0]), { status: "queued", to: String(params[5]) });
      return [];
    }
    if (text.includes("SET status = 'sending'")) {
      const row = saved.get(String(params[0]));
      if (!row || row.status !== "queued") return [];
      row.status = "sending";
      return [{ job_id: params[0], business: "emoro", status: "sending", subject: "Re", html: "Hi", message_id: "", to_address: row.to }];
    }
    if (text.startsWith("SELECT")) return [];
    return [];
  }) as Query;
  const morning = new Date("2026-12-06T23:00:00.000Z");
  const queued = await queueCompletionEmail({
    phones: ["0411111111"],
    env: { PLATFORM_NATIVE_COMPLETION_EMAIL: "1", PLATFORM_REAL_COMPLETION_EMAIL: "1" },
    now: morning,
    query,
    mail: async (message) => {
      sent.push(message);
      return { sent: true, messageId: "<x>" };
    },
    alreadyEmailed: async () => "no",
    letter: { jobId: "job-real", business: "emoro", address: "1 Hopetoun St", names: ["Ada"], vacant: false, replyTo: "", emails: ["ada@example.com"] },
  });
  assert.equal(queued.status, "sent");
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.to, "ada@example.com");
  assert.equal(sent[0]?.cc, undefined);
  assert.equal(sent[0]?.to.includes("zhuyubskl"), false);

  const reviewSent: PmReviewMail[] = [];
  const rows = new Map<string, Record<string, unknown>>();
  const reviewQuery = (async (text: string, params: unknown[] = []) => {
    if (text.includes("CREATE") || text.startsWith("ALTER")) return [];
    if (text.startsWith("INSERT")) {
      rows.set(String(params[0]), { job_id: params[0], business: params[1], status: "queued", score: params[2], comment: params[3], subject: params[4], body: params[5], reply_to: params[6], kind: params[7], to_address: params[8] });
      return [{ job_id: params[0] }];
    }
    if (text.includes("SET status = 'sending'")) {
      const row = rows.get(String(params[0]));
      if (!row || row.status !== "queued") return [];
      row.status = "sending";
      return [row];
    }
    if (text.includes("SET status = 'sent'")) return [];
    if (text.startsWith("SELECT")) return [];
    return [];
  }) as Query;
  const placed = await placePmReview({
    jobId: "42f91037f9ca8100a6aad3485b787543",
    business: "emoro",
    address: "1 Hopetoun St",
    score: 9,
    comment: "Good",
    phones: ["0411111111"],
    vacant: false,
    pmEmail: "pm@agency.com",
    tenantName: "Ada",
    tenantEmail: "ada@example.com",
    tenantReply: "",
    scheduleReply: "",
    env: { PLATFORM_NATIVE_PM_REVIEW_EMAIL: "1", PLATFORM_REAL_PM_REVIEW_EMAIL: "1" },
    now: morning,
    query: reviewQuery,
    mail: async (message) => {
      reviewSent.push(message);
      return { sent: true, messageId: "<pm>" };
    },
  });
  assert.equal(placed.status, "sent");
  assert.equal(reviewSent[0]?.to, "pm@agency.com");
  assert.equal(reviewSent.length, 1);
});

test("the next native invoice leaves a gap and a stale copy counter cannot lower it", () => {
  assert.equal(nextRealInvoiceNumber("emoro", [], 170), "EMB_INV_0200");
  assert.equal(nextRealInvoiceNumber("emoro", ["EMB_INV_0175_Unit 2/746 Elgar Rd, Doncaster_2026-12-07"], 170), "EMB_INV_0200");
  assert.equal(highestInvoiceSequence("emoro", ["EMB_INV_0174", "EMB_INV_0175"], 170), 199);
  assert.equal(highestTestInvoiceSequence(["TEST_INV_S028", "already TEST_INV_S007"]), 28);
  assert.equal(notionInvoiceDeskState("Sent (Deposit Tax Invoice)", "").sent, true);
  assert.equal(notionInvoiceDeskState("Draft", "").sent, false);
  assert.equal(nextRealInvoiceNumber("emoro", ["EMB_INV_0210"], 190), "EMB_INV_0211");
  assert.equal(nextRealInvoiceNumber("emporo", [], 138), "EMP_INV_0160");
  assert.equal(nextRealInvoiceNumber("emporo", ["EMP_INV_0137"], 138), "EMP_INV_0160");
});

test("an empty copy uses the Notion doc id, and a saved copy id is not replaced", async () => {
  assert.equal(docIdToUse("", "notion-doc"), "notion-doc");
  assert.equal(docIdToUse("copy-doc", "notion-doc"), "copy-doc");
  assert.equal(docIdToUse("  ", ""), "");
  const fetchImpl: typeof fetch = async () => Response.json({
    results: [
      { id: "page-other", properties: { "Invoice ID": { title: [{ plain_text: "TEST_INV_S011" }] }, "Doc ID (General)": { rich_text: [{ plain_text: "other-doc" }] } } },
      { id: "page-1", properties: { "Invoice ID": { title: [{ plain_text: "TEST_INV_S015" }] }, "Doc ID (General)": { rich_text: [{ plain_text: "already-there" }] } } },
    ],
  });
  const found = await readNotionInvoiceDoc({ business: "emoro", jobId: "job", type: "general", number: "TEST_INV_S015", token: "token", fetchImpl });
  assert.equal(found.docId, "already-there");
  assert.equal(found.pageId, "page-1");
});

test("Notion fills a job the copy is missing and replaces a stale status, without writing", () => {
  const copy: TodayRow = { id: "job-1", business: "emoro", title: "Caroline Kew", address: "Caroline", status: "Scheduled", scheduled_at: "2026-12-09T09:00:00+11:00", scheduled_end: "", phones: "0411111111" };
  const notion: TodayRow[] = [
    { ...copy, status: "In Progress" },
    { id: "job-2", business: "emoro", title: "1 Hopetoun St Mitcham", address: "1 Hopetoun St", status: "Scheduled", scheduled_at: "2026-12-09T10:00:00+11:00", scheduled_end: "", phones: "" },
  ];
  const merged = mergeTodayRows([copy], notion);
  assert.equal(merged.find((row) => row.id === "job-1")?.status, "In Progress");
  assert.equal(merged.some((row) => row.title === "1 Hopetoun St Mitcham"), true);
  const jobs = todayJobsFromRows(merged, "2026-12-09", false);
  assert.equal(jobs.map((job) => job.title).join("|"), "Caroline Kew|1 Hopetoun St Mitcham");
});

test("the copy sync stays once a day, and this change does not add a writer", () => {
  const schedule = copySyncSchedule();
  assert.equal(schedule.cron, "0 7 * * *");
  assert.match(schedule.when, /18:00 Melbourne/);
  assert.match(schedule.whatItWrites, /does not refresh invoices|Invoices are not refreshed/);
  assert.match(schedule.readThrough, /Jobs today/);
});
