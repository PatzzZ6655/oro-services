import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { Query } from "@/lib/jobs/queries";
import { deskDefaultChecklist, deskInferredFacts, deskStepJobContext } from "@/lib/jobs-app/desk-steps";
import { joinDeskRows, type DeskRow } from "@/lib/jobs-app/desk-list";
import { appendJobStepLog, undoJobStepLog, updateJobStepChecklist } from "@/lib/platform/jobs/step-log-store";

const jobId = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const compactJobId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const logId = "log-owned-1";

type Call = { text: string; params: unknown[] };

function fakeQuery(handler: (text: string, params: unknown[]) => unknown[]): { query: Query; calls: Call[] } {
  const calls: Call[] = [];
  const query: Query = async (text, params = []) => {
    calls.push({ text, params });
    if (/^\s*(CREATE|ALTER)\b/i.test(text)) return [] as never[];
    return handler(text, params) as never[];
  };
  return { query, calls };
}

function wrote(calls: Call[], pattern: RegExp): boolean {
  return calls.some((call) => pattern.test(call.text));
}

test("checklist update fails when no row matches log, job, and business", async () => {
  const missing = fakeQuery(() => []);
  assert.equal(await updateJobStepChecklist({ id: logId, jobId, business: "emoro", checklist: { items: { a: "done" } } }, missing.query), false);
  assert.equal(wrote(missing.calls, /UPDATE platform\.job_step_log/), true);
  assert.equal(missing.calls.some((call) => /UPDATE platform\.job_step_log/.test(call.text) && /business = \$3/.test(call.text) && /RETURNING id/.test(call.text)), true);

  const wrongJob = fakeQuery((text, params) => {
    if (!/UPDATE platform\.job_step_log/.test(text)) return [];
    if (params[0] === logId && params[1] === jobId && params[2] === "emoro") return [{ id: logId }];
    return [];
  });
  assert.equal(await updateJobStepChecklist({ id: logId, jobId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", business: "emoro", checklist: {} }, wrongJob.query), false);
  assert.equal(await updateJobStepChecklist({ id: logId, jobId, business: "emporo", checklist: {} }, wrongJob.query), false);
  assert.equal(await updateJobStepChecklist({ id: logId, jobId, business: "emoro", checklist: { items: { a: "done" } } }, wrongJob.query), true);
});

test("undo fails when no row matches log, job, and business", async () => {
  const missing = fakeQuery(() => []);
  assert.equal(await undoJobStepLog({ id: logId, jobId, business: "emoro", now: "2026-12-22T01:00:00.000Z" }, missing.query), false);
  assert.equal(missing.calls.some((call) => /UPDATE platform\.job_step_log/.test(call.text) && /business = \$3/.test(call.text) && /RETURNING id/.test(call.text)), true);

  const owned = fakeQuery((text, params) => {
    if (!/SET deleted_at/.test(text)) return [];
    if (params[0] === logId && String(params[1]).replace(/-/g, "") === compactJobId && params[2] === "emoro") return [{ id: logId }];
    return [];
  });
  assert.equal(await undoJobStepLog({ id: logId, jobId: "other-job", business: "emoro" }, owned.query), false);
  assert.equal(await undoJobStepLog({ id: logId, jobId, business: "emporo" }, owned.query), false);
  assert.equal(await undoJobStepLog({ id: logId, jobId: compactJobId, business: "emoro", now: "2026-12-22T01:00:00.000Z" }, owned.query), true);
});

test("append rejects a job that does not exist for that business", async () => {
  const missing = fakeQuery((text) => {
    if (/FROM platform\.jobs/.test(text) && /SELECT notion_id/.test(text)) return [];
    return [];
  });
  assert.equal(await appendJobStepLog({ jobId, business: "emoro", stepKey: "intro_email" }, missing.query), null);
  assert.equal(wrote(missing.calls, /INSERT INTO platform\.job_step_log/), false);

  const otherBusiness = fakeQuery((text, params) => {
    if (/FROM platform\.jobs/.test(text) && /SELECT notion_id/.test(text)) {
      return params[0] === jobId && params[1] === "emporo" ? [{ notion_id: jobId }] : [];
    }
    return [];
  });
  assert.equal(await appendJobStepLog({ jobId, business: "emoro", stepKey: "intro_email" }, otherBusiness.query), null);
  assert.equal(wrote(otherBusiness.calls, /INSERT INTO platform\.job_step_log/), false);

  const native = fakeQuery((text, params) => {
    if (/FROM platform\.jobs/.test(text) && /SELECT notion_id/.test(text)) {
      return params[1] === "emoro" ? [{ notion_id: jobId }] : [];
    }
    return [];
  });
  const saved = await appendJobStepLog({
    jobId,
    business: "emoro",
    stepKey: "intro_email",
    checklist: { items: { "email-intro": "done" } },
    now: "2026-12-22T02:00:00.000Z",
  }, native.query);
  assert.equal(saved?.stepKey, "intro_email");
  assert.equal(saved?.checklist.items?.["email-intro"], "done");
  assert.equal(wrote(native.calls, /INSERT INTO platform\.job_step_log/), true);
});

test("desktop inferred checklist has no log id, and the shared checklist only reports a confirmed save", () => {
  const row = joinDeskRows(
    [{
      jobId: compactJobId,
      business: "emoro",
      address: "TEST 1 Edge St",
      title: "TEST tap",
      status: "New Work Order",
      introStatus: "sent",
      introAt: "2026-12-20T01:00:00.000Z",
    } satisfies Partial<DeskRow>],
    [],
    [],
  )[0]!;
  const focus = deskDefaultChecklist({
    jobId: compactJobId,
    business: "emoro",
    job: deskStepJobContext(row),
    logs: [],
    inferred: deskInferredFacts(row),
  });
  assert.equal(focus.stepKey, "intro_email");
  assert.equal(focus.logId, "");

  const checklist = readFileSync(new URL("../src/components/jobs/next-step-checklist.tsx", import.meta.url), "utf8");
  const route = readFileSync(new URL("../src/app/jobs/api/job/route.ts", import.meta.url), "utf8");
  const desk = readFileSync(new URL("../src/components/jobs/desk-steps-panel.tsx", import.meta.url), "utf8");
  const job = readFileSync(new URL("../src/components/jobs/job-record-screen.tsx", import.meta.url), "utf8");
  assert.equal(checklist.includes(".catch(() => undefined)"), false);
  assert.equal(checklist.includes('if (!logId) return'), false);
  assert.doesNotMatch(checklist, /appendStepLog/);
  assert.match(checklist, /if \(!hasLog\) return false/);
  assert.match(checklist, /The checklist was not saved/);
  assert.match(checklist, /if \(!await save\(/);
  assert.match(checklist, /setChecklist\(next\)/);
  assert.match(route, /updateJobStepChecklist\(\{ id: logId, jobId, business, checklist \}\)/);
  assert.match(route, /undoJobStepLog\(\{ id: logId, jobId, business \}\)/);
  assert.match(desk, /NextStepChecklist/);
  assert.match(job, /StepsBoard/);
});
