import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { joinDeskRows, type DeskRow } from "@/lib/jobs-app/desk-list";
import { overlayDeskScheduled } from "@/lib/platform/jobs/schedule-sync-store";
import {
  deskDefaultChecklist,
  deskInferredFacts,
  deskStageStepKey,
  deskStepChangeNote,
  deskStepJobContext,
  deskStepLogsFor,
} from "@/lib/jobs-app/desk-steps";
import { boardStepKeys, skipLabel, suggestNextSteps, vacantMainline } from "@/lib/jobs-app/step-library";
import { createMemoryStepLog } from "@/lib/jobs-app/step-log";

const jobId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function row(patch: Partial<DeskRow> = {}): DeskRow {
  return joinDeskRows(
    [{
      jobId,
      business: "emoro",
      address: "TEST 1 Edge St",
      title: "TEST tap",
      status: "New Work Order",
      tenantEmail: "tenant@example.com",
      tenantPhone: "0430016655",
      ...patch,
    }],
    [],
    [],
  )[0]!;
}

test("desktop desk payload keeps scheduled overlay and attaches step logs plus keys collected", () => {
  const booked = overlayDeskScheduled([{ jobId, scheduled: "", keysCollectedAt: "2026-12-21T01:00:00.000Z" }], new Map([[jobId, "2026-12-22T09:00"]]));
  assert.equal(booked[0]?.scheduled, "2026-12-22T09:00");
  assert.equal(booked[0]?.keysCollectedAt, "2026-12-21T01:00:00.000Z");
  const logs = deskStepLogsFor(new Map([[jobId, [{
    id: "log-1",
    jobId,
    business: "emoro",
    stepKey: "intro_email",
    outcome: "done",
    contactId: "",
    contactLabel: "",
    recordedAt: "2026-12-20T01:00:00.000Z",
    appointmentAt: "",
    source: "manual",
    note: "",
    checklist: {},
    deletedAt: "",
  }]]]), jobId);
  assert.equal(logs[0]?.stepKey, "intro_email");
  const load = readFileSync(new URL("../src/lib/jobs-app/desk-load.ts", import.meta.url), "utf8");
  assert.match(load, /listJobStepLogsForJobs/);
  assert.match(load, /loadKeysCollectedMap/);
  assert.match(load, /loadFirstBookingAtMap/);
  assert.match(load, /overlayDeskScheduled/);
  assert.match(load, /chooseDeskJobs/);
  assert.match(load, /stepLogs: deskStepLogsFor/);
  assert.match(load, /keysCollectedAt: deskStampFor/);
});

test("opening a desktop job derives the side checklist from the latest log or the current stage", () => {
  const fresh = row();
  const job = deskStepJobContext(fresh);
  const inferred = deskInferredFacts(fresh);
  assert.equal(deskStageStepKey(job, inferred), "intro_email");
  const initial = deskDefaultChecklist({ jobId, business: "emoro", job, logs: [], inferred });
  assert.equal(initial.stepKey, "intro_email");
  assert.equal(initial.logId, "");
  assert.equal(suggestNextSteps(initial.stepKey, job).label, "Intro email");

  const contacting = row({ status: "Contacting Tenant 1", introStatus: "sent", firstBookingAt: "2026-12-20T02:00:00.000Z" });
  assert.equal(deskStageStepKey(deskStepJobContext(contacting), deskInferredFacts(contacting)), "contacting_1");

  const booked = row({ status: "Scheduled", scheduled: "2026-12-22T09:00" });
  assert.equal(deskStageStepKey(deskStepJobContext(booked), deskInferredFacts(booked)), "book_1");

  const store = createMemoryStepLog();
  store.append({ jobId, business: "emoro", stepKey: "first_contact_sms", outcome: "sent", contactId: "", contactLabel: "", recordedAt: "2026-12-20T03:00:00.000Z", appointmentAt: "", source: "sms", note: "", checklist: {} });
  store.append({ jobId, business: "emoro", stepKey: "book_1", outcome: "booked", contactId: "", contactLabel: "", recordedAt: "2026-12-23T03:00:00.000Z", appointmentAt: "2026-12-22T09:00:00.000Z", source: "calendar", note: "", checklist: { items: { "sms-confirm": "skipped" } } });
  const latest = deskDefaultChecklist({ jobId, business: "emoro", job: deskStepJobContext(booked), logs: store.list(jobId), inferred: deskInferredFacts(booked) });
  assert.equal(latest.stepKey, "book_1");
  assert.equal(latest.logId, store.list(jobId)[0]?.id);
  const justLogged = deskDefaultChecklist({
    jobId,
    business: "emoro",
    job: deskStepJobContext(booked),
    logs: store.list(jobId),
    inferred: deskInferredFacts(booked),
    logged: { logId: "log-now", stepKey: "first_contact_call" },
  });
  assert.deepEqual(justLogged, { logId: "log-now", stepKey: "first_contact_call" });
});

test("vacant, neighbour, and no-email desktop rows keep the same board adaptations", () => {
  const vacant = row({ status: "Job Key Appointing", vacant: true, contactParty: "vacant", keyPickupOn: "2026-12-22" });
  const vacantJob = deskStepJobContext(vacant);
  assert.deepEqual(boardStepKeys(vacantJob), [...vacantMainline]);
  assert.equal(deskStageStepKey(vacantJob, deskInferredFacts(vacant)), "add_to_calendar");
  const collected = row({ status: "In Progress", vacant: true, keysCollectedAt: "2026-12-22T01:00:00.000Z" });
  assert.equal(deskInferredFacts(collected).keysCollectedAt, "2026-12-22T01:00:00.000Z");
  assert.equal(deskStageStepKey(deskStepJobContext(collected), deskInferredFacts(collected)), "keys_collected");

  const fence = { ...row({ title: "TEST rear fence" }), quote: { pageId: "q", jobId, number: "Q1", docId: "", pdfUrl: "", fenceQuote: true } };
  assert.equal(deskStepJobContext(fence).fence, true);
  assert.equal(boardStepKeys(deskStepJobContext(fence)).includes("contact_neighbour"), true);

  const muted = deskStepJobContext(row({ tenantEmail: "", tenantEmailMuted: true }));
  assert.equal(muted.hasEmail, false);
  const suggestion = suggestNextSteps("intro_email", muted);
  assert.equal(suggestion.noEmail, true);
  assert.equal(suggestion.actions.some((action) => action.muted && action.label.includes("No email (Skip)")), true);
  assert.equal(skipLabel, "Skip");
  assert.equal(deskStepChangeNote("log"), "Step recorded.");
  assert.equal(deskStepChangeNote("skip"), "Step skipped.");
  assert.equal(deskStepChangeNote("undo"), "Step undone.");
});

test("desktop /jobs/list details show the Steps board beside an always-visible checklist", () => {
  const board = readFileSync(new URL("../src/components/jobs/desk-board.tsx", import.meta.url), "utf8");
  const panel = readFileSync(new URL("../src/components/jobs/desk-steps-panel.tsx", import.meta.url), "utf8");
  const desk = readFileSync(new URL("../src/components/jobs/desk-list.tsx", import.meta.url), "utf8");
  const job = readFileSync(new URL("../src/components/jobs/job-record-screen.tsx", import.meta.url), "utf8");
  const home = readFileSync(new URL("../src/components/jobs/home-screen.tsx", import.meta.url), "utf8");
  const calendar = readFileSync(new URL("../src/components/jobs/calendar-screen.tsx", import.meta.url), "utf8");
  const desktop = board.slice(board.indexOf("export function DeskBoard"), board.indexOf("function DeskTableRow"));
  const phone = board.slice(board.indexOf("export function PhoneBoard"), board.indexOf("function PhoneCard"));
  assert.match(desktop, /interactiveSteps/);
  assert.match(board, /DeskStepsPanel/);
  assert.match(board, /interactiveSteps \?/);
  assert.match(panel, /StepsBoard/);
  assert.match(panel, /NextStepChecklist/);
  assert.match(panel, /hideChecklist/);
  assert.match(panel, /deskDefaultChecklist/);
  assert.match(panel, /min-\[900px\]:grid-cols-2/);
  assert.match(panel, /newTab/);
  assert.match(panel, /refreshOnAction/);
  assert.match(panel, /\/jobs\/api\/job/);
  assert.match(panel, /action: "load"/);
  assert.equal(panel.includes("这次不记"), false);
  assert.match(desk, /onJobPatch/);
  assert.match(desk, /onRefresh=\{\(\) => \{ refreshDesk\(\); \}\}/);
  assert.equal(phone.includes("DeskStepsPanel"), false);
  assert.equal(phone.includes("interactiveSteps"), false);
  assert.match(phone, /<DeskSummary/);
  assert.equal(job.includes("hideChecklist"), false);
  assert.equal(job.includes("DeskStepsPanel"), false);
  assert.equal(home.includes("DeskStepsPanel"), false);
  assert.equal(calendar.includes("DeskStepsPanel"), false);
  const checklist = readFileSync(new URL("../src/components/jobs/next-step-checklist.tsx", import.meta.url), "utf8");
  assert.match(checklist, /skipLabel/);
  assert.equal(checklist.includes("这次不记"), false);
  assert.equal(checklist.includes(".catch(() => undefined)"), false);
  assert.match(checklist, /The checklist was not saved/);
});
