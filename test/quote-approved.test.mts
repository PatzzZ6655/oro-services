import assert from "node:assert/strict";
import test from "node:test";
import { chaseNextStatus } from "@/lib/job-status/chase";
import { advanceApprovedQuotes, quoteApprovedNext, quoteApprovedStatus, quoteApprovedTransition } from "@/lib/job-status/quote-approved";
import type { Query } from "@/lib/jobs/queries";
import { testJobPhone } from "@/lib/platform/test-job";

const jobId = "e2a99c4d87e94f3da99f35d777781c32";

function notionPage(status: string, phone = testJobPhone) {
  return {
    id: "e2a99c4d-87e9-4f3d-a99f-35d777781c32",
    properties: {
      Job: { title: [{ plain_text: "Leaking tap" }] },
      Status: { select: { name: status } },
      "Property Address (rollup)": { rollup: { array: [{ title: [{ plain_text: "1 Test Street" }] }] } },
      "Contact Phone": { rollup: { array: [{ phone_number: phone }] } },
    },
  };
}

function harness(phone = testJobPhone) {
  const state = { status: quoteApprovedStatus, edits: 0, chases: 0, notionWrites: 0 };
  const calls: string[] = [];
  const query = (async (text: string, params: unknown[] = []) => {
    calls.push(text);
    if (text.includes("FROM platform.job_tenants")) return [{ phone }];
    if (text.includes("FROM platform.job_edits")) return state.edits > 0 ? [{ id: "logged" }] : [];
    if (text.includes("FROM platform.tenant_chases")) return state.chases > 0 ? [{ id: "chase" }] : [];
    if (text.startsWith("UPDATE platform.jobs")) {
      state.status = String(params[1] ?? "");
      return [];
    }
    if (text.includes("INSERT INTO platform.job_edits")) {
      state.edits += 1;
      return [];
    }
    if (text.includes("INSERT INTO platform.tenant_chases")) {
      state.chases += 1;
      return [];
    }
    if (text.includes("FROM platform.jobs")) return [{ notion_id: jobId, business: "emoro", status: state.status, address: "1 Test Street" }];
    return [];
  }) as Query;
  const fetchImpl = async (input: string) => {
    if (input.includes("/pages/")) {
      state.notionWrites += 1;
      return new Response("{}", { status: 200 });
    }
    const results = input.includes("e2a99c4d-87e9-4f3d-a99f-35d777781c32") ? [notionPage(quoteApprovedStatus, phone)] : [];
    return new Response(JSON.stringify({ results, has_more: false }), { status: 200 });
  };
  return { state, calls, query, fetchImpl };
}

test("only Quote (Approved) advances, and invoice or leave statuses stay with Make", () => {
  assert.equal(quoteApprovedTransition(quoteApprovedStatus), quoteApprovedNext);
  assert.equal(quoteApprovedTransition(" Quote (Approved) "), quoteApprovedNext);
  for (const status of ["Quoting", "In Progress", "Invoicing (deposit)", "Invoicing (Stage 1)", "Invoicing (Stage 2)", "Invoicing (final)", "Invoicing (deposit)_received", "Invoicing (final)_received", "Overdued", "Complete", "Mark as Job Finish", quoteApprovedNext]) {
    assert.equal(quoteApprovedTransition(status), null, status);
  }
  assert.equal(chaseNextStatus(1, quoteApprovedNext), quoteApprovedNext);
  assert.equal(chaseNextStatus(3, quoteApprovedNext), quoteApprovedNext);
  assert.equal(chaseNextStatus(1, "Contacting Tenant 0"), "Contacting Tenant 1");
});

test("a test job moves once, starts the in-progress chase, and a second pass does not repeat it", async () => {
  const { state, calls, query, fetchImpl } = harness();
  const env = { PLATFORM_TEST_ONLY_JOBS: "1", NOTION_TOKEN: "secret" };
  const first = await advanceApprovedQuotes({ query, env, token: "secret", fetchImpl });
  assert.deepEqual(first.advanced, [jobId]);
  assert.equal(state.status, quoteApprovedNext);
  assert.equal(state.edits, 1);
  assert.equal(state.chases, 1);
  assert.equal(state.notionWrites, 1);
  const chaseInsert = calls.find((text) => text.includes("INSERT INTO platform.tenant_chases")) ?? "";
  assert.match(chaseInsert, /intended_status/);
  assert.equal(calls.some((text) => text.includes("sendMessage")), false);
  const second = await advanceApprovedQuotes({ query, env, token: "secret", fetchImpl });
  assert.deepEqual(second.advanced, []);
  assert.equal(second.repeated, 1);
  assert.equal(state.edits, 1);
  assert.equal(state.chases, 1);
  assert.equal(state.notionWrites, 2);
});

test("a real job is left on Quote (Approved)", async () => {
  const { state, query, fetchImpl } = harness("0400000000");
  const result = await advanceApprovedQuotes({ query, env: { PLATFORM_TEST_ONLY_JOBS: "1" }, token: "secret", fetchImpl });
  assert.equal(result.skipped, 1);
  assert.deepEqual(result.advanced, []);
  assert.equal(state.status, quoteApprovedStatus);
  assert.equal(state.edits, 0);
  assert.equal(state.chases, 0);
  assert.equal(state.notionWrites, 0);
});
