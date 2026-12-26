import assert from "node:assert/strict";
import test from "node:test";
import {
  applyPlumbingPolishGuard,
  buildDualPdfReadyPayload,
  emptyPlumbingReportDraft,
  handlePlumbingPolishPost,
  lockedReportFieldsUnchanged,
  parsePlumbingPolishRequest,
  parsePlumbingReportDraft,
  polishPlumbingNarratives,
  SPECIALIST_LEAK_RANGE_LABEL,
} from "@/lib/platform/reports/plumbing/index";

function sampleDraft() {
  return parsePlumbingReportDraft({
    ...emptyPlumbingReportDraft(new Date("2026-12-26T01:00:00.000Z")),
    billingEntity: "emporo",
    jobId: "JOB-1001",
    trade: "plumbing",
    propertySummary: "12 Test Street",
    agencyCompanyName: "Barry Plant - Jane Gao",
    inspectionDate: "2026-12-20",
    selectedModules: ["leak_investigation", "specialist_partner_referral", "recommendations_compliance"],
    findingsSummary: "Moisture was found under the kitchen sink.",
    workCompleted: "Isolated the supply and replaced the leaking flexi hose.",
    recommendations: `Consider specialist leak detection at ${SPECIALIST_LEAK_RANGE_LABEL}.`,
  });
}

const injected = {
  findingsSummary: "Attended and found moisture under the sink.",
  workCompleted: "Replaced the leaking flexi hose.",
  recommendations: "Keep the cupboard dry.",
  billingEntity: "emoro",
  legalName: "Hacked Pty Ltd",
  abn: "00 000 000 000",
  licenceNumber: "HACK-LICENCE",
  reportNumber: "HACK_RPT_9999",
  jobId: "HACK-JOB",
  inspectionDate: "1999-01-01",
  agencyCompanyName: "Jane Gao",
  trade: "handyman",
  reportMode: "none",
  selectedModules: [],
  specialistRangeLabel: "$550–$750 + GST",
  specialistMinIncGstCents: 1,
  specialistMaxIncGstCents: 1,
};

test("the polish request parser keeps narrative text and ignores injected locked fields", () => {
  const parsed = parsePlumbingPolishRequest({
    instruction: "Make it shorter for the agency",
    draft: sampleDraft(),
    ...injected,
  });
  assert.equal(parsed.draft.billingEntity, "emporo");
  assert.equal(parsed.draft.jobId, "JOB-1001");
  assert.equal(parsed.draft.reportNumber, "EMP_RPT_DRAFT");
  assert.equal(parsed.draft.inspectionDate, "2026-12-20");
  assert.equal(parsed.draft.agencyCompanyName, "Barry Plant");
  assert.equal(parsed.draft.trade, "plumbing");
  assert.equal(parsed.draft.reportMode, "formal");
  assert.equal(parsed.draft.findingsSummary, "Attended and found moisture under the sink.");
});

test("AI polish cannot alter entity, ABN, licence, report number, job id, date, agency, trade, modules, or specialist figures", () => {
  const current = sampleDraft();
  const preview = buildDualPdfReadyPayload(current);
  const guarded = applyPlumbingPolishGuard(preview, injected, current);
  assert.equal(guarded.report.findingsSummary, "Attended and found moisture under the sink.");
  assert.equal(guarded.report.workCompleted, "Replaced the leaking flexi hose.");
  assert.equal(guarded.locked.billingEntity, "emporo");
  assert.equal(guarded.locked.legalName, "Emporo Plumbing Pty Ltd");
  assert.equal(guarded.locked.abn, "63 695 532 944");
  assert.equal(guarded.locked.licenceNumber, preview.locked.licenceNumber);
  assert.equal(guarded.locked.reportNumber, "EMP_RPT_DRAFT");
  assert.equal(guarded.locked.jobId, "JOB-1001");
  assert.equal(guarded.locked.inspectionDate, "2026-12-20");
  assert.equal(guarded.locked.agencyCompanyName, "Barry Plant");
  assert.equal(guarded.locked.trade, "plumbing");
  assert.equal(guarded.locked.reportMode, "formal");
  assert.deepEqual(guarded.locked.selectedModules, current.selectedModules);
  assert.equal(guarded.locked.specialistRangeLabel, SPECIALIST_LEAK_RANGE_LABEL);
  assert.equal(guarded.locked.specialistMinIncGstCents, 55000);
  assert.equal(guarded.locked.specialistMaxIncGstCents, 75000);
  assert.equal(lockedReportFieldsUnchanged(preview.locked, guarded.locked), true);
  assert.equal(guarded.report.entity.abn, "63 695 532 944");
});

test("a mock Gemini payload that injects locked fields is stripped before the preview is returned", async () => {
  const fetchImpl: typeof fetch = async () => Response.json({
    candidates: [{
      content: {
        parts: [{
          text: JSON.stringify(injected),
        }],
      },
    }],
  });
  const result = await polishPlumbingNarratives({
    instruction: "Rewrite the findings cleanly in plain English",
    draft: sampleDraft(),
  }, {
    env: { GEMINI_API_KEY: "test-gemini-key" },
    fetchImpl,
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.findingsSummary, "Attended and found moisture under the sink.");
  assert.equal(result.payload.locked.abn, "63 695 532 944");
  assert.equal(result.payload.locked.reportNumber, "EMP_RPT_DRAFT");
  assert.equal(result.payload.locked.jobId, "JOB-1001");
  assert.equal(result.payload.locked.inspectionDate, "2026-12-20");
  assert.equal(result.payload.locked.specialistRangeLabel, SPECIALIST_LEAK_RANGE_LABEL);
  assert.equal(result.payload.report.entity.legalName, "Emporo Plumbing Pty Ltd");
});

test("polish fails closed with a clear message when no Gemini key is configured", async () => {
  const missing = await handlePlumbingPolishPost({
    instruction: "Make it shorter",
    draft: sampleDraft(),
  }, { env: {} });
  assert.equal(missing.status, 503);
  assert.equal(missing.body.ok, false);
  assert.match(String(missing.body.message), /GEMINI_API_KEY/);
});

test("the polish handler returns only guarded narrative fields from a hostile model body", async () => {
  const handled = await handlePlumbingPolishPost({
    instruction: "Make it softer",
    draft: sampleDraft(),
    abn: "00 000 000 000",
    specialistRangeLabel: "$1 + GST",
  }, {
    env: { GEMINI_SMS_API_KEY: "test-gemini-key" },
    fetchImpl: async () => Response.json({
      candidates: [{ content: { parts: [{ text: JSON.stringify(injected) }] } }],
    }),
  });
  assert.equal(handled.status, 200);
  assert.equal(handled.body.findingsSummary, "Attended and found moisture under the sink.");
  const payload = handled.body.payload as ReturnType<typeof buildDualPdfReadyPayload>;
  assert.equal(payload.locked.abn, "63 695 532 944");
  assert.equal(payload.locked.reportNumber, "EMP_RPT_DRAFT");
  assert.equal(payload.locked.specialistRangeLabel, SPECIALIST_LEAK_RANGE_LABEL);
});
