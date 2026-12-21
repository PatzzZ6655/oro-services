import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { requireJobsUser } from "@/lib/jobs-app/guard";
import type { JobRecord } from "@/lib/jobs-app/job-record";
import { chaseNextStatus } from "@/lib/job-status/chase";
import { applySmsPurpose, smsPurposeStepMode, type SmsPurposeApplyDeps } from "@/lib/sms-purpose-apply";
import { jobNextView, jobStepLinks } from "@/lib/jobs-app/next-step";
import { statusMove } from "@/lib/jobs-app/status-catch-up";
import { isSmsChooserUrl, smsChooserFromParams } from "@/lib/sms-chooser";
import { scheduleSmsHref } from "@/lib/jobs-app/schedule-sms";
import {
  clearSmsPurposePending,
  planSmsPurpose,
  readSmsPurposePending,
  smsPurposeAfterOpen,
  smsPurposeLinked,
  smsPurposeNone,
  smsPurposeOptions,
  writeSmsPurposePending,
} from "@/lib/sms-purpose";

const jobId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function memoryStore(seed: Record<string, string> = {}) {
  const data = { ...seed };
  return {
    getItem(key: string) {
      return data[key] ?? null;
    },
    setItem(key: string, value: string) {
      data[key] = value;
    },
    removeItem(key: string) {
      delete data[key];
    },
    data,
  };
}

function job(status: string): JobRecord {
  return {
    business: "emoro",
    jobId,
    title: "TEST tap",
    address: "1 Test Street",
    status,
    scheduled: "",
    vacant: false,
    keyPickupDate: "",
    keyEmailStatus: "",
    keysReturned: false,
    keysReturnedAt: "",
    neighbour: "none",
    neighbourAt: "",
    description: "",
    customer: "Pat",
    pmEmail: "",
    pmPhone: "",
    contacts: [{ pageId: "c1", name: "Test Tenant", phone: "0430016655", email: "", role: "tenant", googleStatus: "" }],
  };
}

test("the SMS purpose dropdown always starts on do-not-change and lists the workflow names", () => {
  assert.equal(smsPurposeOptions[0]?.id, smsPurposeNone);
  assert.equal(smsPurposeOptions[0]?.label, "Do not change job status (SMS only)");
  assert.equal(smsPurposeOptions[0]?.labelZh, "不改变工单状态（只发短信）");
  assert.deepEqual(smsPurposeOptions.map((option) => option.label), [
    "Do not change job status (SMS only)",
    "Contacting 1",
    "Contacting 2",
    "Contacting 3",
    "Quoting",
    "In Progress",
    "Return Visit",
    "After-sales / Warranty",
  ]);
  assert.equal(smsPurposeLinked("", "emoro"), false);
  assert.equal(smsPurposeLinked(jobId, ""), false);
  assert.equal(smsPurposeLinked(jobId, "emoro"), true);
  const chooser = readFileSync(new URL("../src/components/sms/status-sms-chooser.tsx", import.meta.url), "utf8");
  const group = readFileSync(new URL("../src/components/jobs/group-sms-screen.tsx", import.meta.url), "utf8");
  const panel = readFileSync(new URL("../src/components/sms/sms-purpose-panel.tsx", import.meta.url), "utf8");
  assert.match(chooser, /useSmsPurposeFlow/);
  assert.match(chooser, /purpose\.markOpened/);
  assert.match(group, /useSmsPurposeFlow/);
  assert.match(group, /purpose\.markOpened/);
  assert.match(panel, /useState<SmsPurposeId>\(smsPurposeNone\)/);
  assert.equal(chooser.includes("0-1"), false);
  assert.equal(panel.includes("smsPurpose"), true);
});

test("Plan B opening Messages stores a pending confirm and does not mutate the job", () => {
  const store = memoryStore();
  assert.equal(smsPurposeAfterOpen(smsPurposeNone), "idle");
  assert.equal(smsPurposeAfterOpen("quoting"), "pending");
  writeSmsPurposePending(store, { jobId, business: "emoro", purpose: "quoting", openedAt: "2026-12-21T00:00:00.000Z" });
  const pending = readSmsPurposePending(store, jobId);
  assert.equal(pending?.purpose, "quoting");
  const chooser = readFileSync(new URL("../src/components/sms/status-sms-chooser.tsx", import.meta.url), "utf8");
  const panel = readFileSync(new URL("../src/components/sms/sms-purpose-panel.tsx", import.meta.url), "utf8");
  assert.equal(chooser.includes('action: "smsPurpose"'), false);
  assert.match(panel, /action: "smsPurpose"/);
  assert.match(panel, /visibilitychange/);
  assert.match(panel, /sessionStorage/);
  assert.match(panel, /smsPurposeConfirmLabel/);
  assert.match(panel, /smsPurposeCancelLabel/);
  const labels = readFileSync(new URL("../src/lib/sms-purpose.ts", import.meta.url), "utf8");
  assert.match(labels, /Sent — update to/);
  assert.match(labels, /Did not send \/ Cancel/);
  clearSmsPurposePending(store, jobId);
  assert.equal(readSmsPurposePending(store, jobId), null);
});

test("confirming a purpose writes the existing status and chase step, and cancel leaves the job alone", async () => {
  const writes: Record<string, unknown>[] = [];
  const chase: number[] = [];
  const deps: SmsPurposeApplyDeps = {
    loadJob: async () => ({ ok: true, job: job("New Work Order") }),
    patchJob: async (_id, properties) => {
      writes.push(properties);
      return true;
    },
    rememberStatus: async () => undefined,
    recordChase: async (input) => {
      chase.push(input.step);
    },
    recordAfterSales: async () => ({ ok: true, message: "Updated to After-sales / Warranty" }),
    saveStepMode: async () => true,
    now: () => "2026-12-21T01:00:00.000Z",
  };
  const skipped = await applySmsPurpose({ business: "emoro", jobId, purpose: smsPurposeNone }, deps);
  assert.equal(skipped.ok, false);
  assert.equal(writes.length, 0);

  const contacting = await applySmsPurpose({ business: "emoro", jobId, purpose: "contacting-2" }, deps);
  assert.equal(contacting.ok, true);
  assert.equal(contacting.sends, false);
  assert.equal(contacting.jobStatus, chaseNextStatus(2, "New Work Order"));
  assert.deepEqual(writes[0], { Status: { select: { name: "Contacting Tenant 2" } } });
  assert.deepEqual(chase, [2]);

  writes.length = 0;
  const quoting = await applySmsPurpose({ business: "emoro", jobId, purpose: "quoting" }, deps);
  assert.equal(quoting.jobStatus, "Quoting");
  const progress = await applySmsPurpose({ business: "emoro", jobId, purpose: "in-progress" }, deps);
  assert.equal(progress.jobStatus, "In Progress");
  const visit = await applySmsPurpose({ business: "emoro", jobId, purpose: "return-visit" }, deps);
  assert.equal(visit.jobStatus, "Return Visit");
  assert.equal(planSmsPurpose("contacting-1", "Quoting (Contacting Tenant)")?.kind, "status");
  assert.equal((planSmsPurpose("contacting-1", "Quoting (Contacting Tenant)") as { status: string }).status, "Quoting (Contacting Tenant)");
});

test("After-sales / Warranty records the contact and does not pull a completed job back", async () => {
  const writes: Record<string, unknown>[] = [];
  let afterSales = 0;
  const deps: SmsPurposeApplyDeps = {
    loadJob: async () => ({ ok: true, job: job("Complete") }),
    patchJob: async (_id, properties) => {
      writes.push(properties);
      return true;
    },
    rememberStatus: async () => undefined,
    recordChase: async () => undefined,
    recordAfterSales: async () => {
      afterSales += 1;
      return { ok: true, message: "Updated to After-sales / Warranty" };
    },
    saveStepMode: async () => true,
    now: () => "2026-12-21T01:00:00.000Z",
  };
  const saved = await applySmsPurpose({ business: "emoro", jobId, purpose: "after-sales" }, deps);
  assert.equal(saved.ok, true);
  assert.equal(saved.jobStatus, "Complete");
  assert.equal(saved.sends, false);
  assert.equal(afterSales, 1);
  assert.equal(writes.length, 0);
  assert.deepEqual(planSmsPurpose("after-sales", "Complete"), { kind: "after-sales" });
  assert.deepEqual(planSmsPurpose("after-sales", "Invoicing (final)"), { kind: "after-sales" });
  const invoiced = await applySmsPurpose({ business: "emoro", jobId, purpose: "after-sales" }, {
    ...deps,
    loadJob: async () => ({ ok: true, job: job("Invoicing (final)") }),
  });
  assert.equal(invoiced.jobStatus, "Invoicing (final)");
});

test("the status-update endpoint stays behind the jobs staff session", async () => {
  const denied = await requireJobsUser(new Request("https://oro.example/jobs/api/job", { method: "POST" }));
  assert.equal(denied?.status, 401);
  const body = await denied?.json() as { ok?: boolean; message?: string };
  assert.equal(body.ok, false);
  assert.equal(body.message, "Sign in again.");
  const route = readFileSync(new URL("../src/app/jobs/api/job/route.ts", import.meta.url), "utf8");
  assert.match(route, /requireJobsUser/);
  assert.match(route, /action === "smsPurpose"/);
  assert.equal(route.indexOf("requireJobsUser") < route.indexOf('action === "smsPurpose"'), true);
  assert.match(route, /applySmsPurposeLive/);
  assert.match(route, /sends: false/);
  assert.match(route, /statusOnly: true/);
  const live = readFileSync(new URL("../src/lib/sms-purpose-live.ts", import.meta.url), "utf8");
  const apply = readFileSync(new URL("../src/lib/sms-purpose-apply.ts", import.meta.url), "utf8");
  assert.match(live, /saveStatusStepMode/);
  assert.match(apply, /smsPurposeStepMode/);
  assert.equal(apply.includes("statusCatchUp"), false);
  assert.equal(apply.includes("statusApply"), false);
  assert.equal(apply.includes("sendIntro"), false);
  assert.equal(apply.includes("recordStepSkip"), false);
  assert.equal(live.includes("statusCatchUp"), false);
  assert.equal(live.includes("sendIntroEmail"), false);
});

test("rolling back from In Progress via /sms changes only the status and keeps completed steps", async () => {
  const writes: Record<string, unknown>[] = [];
  const modes: string[] = [];
  const finished = {
    ...job("In Progress"),
    introEmailStatus: "sent",
    firstBookingAt: "2026-12-01T00:00:00.000Z",
    scheduled: "2026-12-14T09:00:00+11:00",
    departedAt: "2026-12-14T09:10:00.000Z",
  };
  const deps: SmsPurposeApplyDeps = {
    loadJob: async () => ({ ok: true, job: finished }),
    patchJob: async (_id, properties) => {
      writes.push(properties);
      return true;
    },
    rememberStatus: async () => undefined,
    recordChase: async () => undefined,
    recordAfterSales: async () => ({ ok: true, message: "Updated to After-sales / Warranty" }),
    saveStepMode: async (_id, mode) => {
      modes.push(mode);
      return true;
    },
    now: () => "2026-12-21T01:00:00.000Z",
  };

  assert.equal(statusMove("In Progress", "Quoting"), "back");
  assert.equal(statusMove("In Progress", "Contacting Tenant 1"), "back");

  const quoting = await applySmsPurpose({ business: "emoro", jobId, purpose: "quoting" }, deps);
  assert.equal(quoting.ok, true);
  assert.equal(quoting.jobStatus, "Quoting");
  assert.equal(quoting.statusStepMode, smsPurposeStepMode);
  assert.equal(quoting.sends, false);
  assert.deepEqual(writes, [{ Status: { select: { name: "Quoting" } } }]);
  assert.deepEqual(modes, ["kept"]);
  assert.equal(finished.introEmailStatus, "sent");
  assert.equal(finished.firstBookingAt, "2026-12-01T00:00:00.000Z");
  assert.equal(finished.scheduled, "2026-12-14T09:00:00+11:00");
  assert.equal(finished.departedAt, "2026-12-14T09:10:00.000Z");

  const keptQuote = jobNextView({
    status: "Quoting",
    introStatus: finished.introEmailStatus,
    smsOpenedAt: finished.firstBookingAt,
    scheduled: finished.scheduled,
    departedAt: finished.departedAt,
    statusStepMode: quoting.statusStepMode,
    hasTenantPhone: true,
  }, jobStepLinks({ jobId, business: "emoro", smsHref: "/sms", bookingAllowed: true }));
  assert.equal(keptQuote.items.find((item) => item.id === "intro")?.state, "done");
  assert.equal(keptQuote.items.find((item) => item.id === "sms")?.state, "done");
  assert.equal(keptQuote.items.find((item) => item.id === "book")?.state, "done");
  assert.equal(keptQuote.items.find((item) => item.id === "intro")?.kept, true);

  writes.length = 0;
  modes.length = 0;
  const contacting = await applySmsPurpose({ business: "emoro", jobId, purpose: "contacting-1" }, deps);
  assert.equal(contacting.jobStatus, "Contacting Tenant 1");
  assert.equal(contacting.statusStepMode, "kept");
  assert.deepEqual(writes, [{ Status: { select: { name: "Contacting Tenant 1" } } }]);
  assert.deepEqual(modes, ["kept"]);
  const keptContact = jobNextView({
    status: "Contacting Tenant 1",
    introStatus: finished.introEmailStatus,
    smsOpenedAt: finished.firstBookingAt,
    scheduled: finished.scheduled,
    departedAt: finished.departedAt,
    statusStepMode: contacting.statusStepMode,
    hasTenantPhone: true,
  }, jobStepLinks({ jobId, business: "emoro", smsHref: "/sms", bookingAllowed: true }));
  assert.equal(keptContact.items.find((item) => item.id === "intro")?.state, "done");
  assert.equal(keptContact.items.find((item) => item.id === "sms")?.state, "done");
  assert.equal(keptContact.items.find((item) => item.id === "book")?.state, "done");
  assert.equal(keptContact.items.some((item) => item.state === "next" && (item.id === "intro" || item.id === "sms")), false);
});

test("linked SMS entry points keep job and business on the chooser URL", () => {
  const href = scheduleSmsHref({
    status: "Contacting Tenant 0",
    vacant: false,
    tenantName: "Test Tenant",
    tenantEmail: "",
    tenantPhone: "0430016655",
    pmName: "Pat",
    pmPhone: "",
    brand: "Emoro Building",
    address: "TEST 1 Test Street",
    jobId,
    business: "emoro",
  });
  assert.match(href, /job=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/);
  assert.match(href, /business=emoro/);
  const params = smsChooserFromParams(new URL(`https://www.orosvc.com/sms?${href.slice(href.indexOf("?") + 1)}`).searchParams);
  assert.equal(params.jobId, jobId);
  assert.equal(params.business, "emoro");
  assert.equal(isSmsChooserUrl(new URL("https://www.orosvc.com/sms?job=abc&business=emporo")), true);
  const calendar = readFileSync(new URL("../src/lib/jobs-app/calendar-feed.ts", import.meta.url), "utf8");
  const menu = readFileSync(new URL("../src/lib/jobs-app/calendar-menu.ts", import.meta.url), "utf8");
  const slack = readFileSync(new URL("../openclaw/jobs/oro_common.py", import.meta.url), "utf8");
  const depart = readFileSync(new URL("../src/components/jobs/depart-screen.tsx", import.meta.url), "utf8");
  const todo = readFileSync(new URL("../src/components/jobs/home-screen.tsx", import.meta.url), "utf8");
  assert.match(calendar, /jobId: row\.job_id/);
  assert.match(calendar, /business,/);
  assert.match(menu, /\/sms\?\$\{jobQuery\(job\)\}/);
  assert.match(slack, /\("job", job\)/);
  assert.match(slack, /\("business", business\)/);
  assert.match(depart, /business=\$\{encodeURIComponent\(done\.job\.business\)\}/);
  assert.match(todo, /\/sms\?job=/);
});
