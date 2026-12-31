import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  buildDualPdfReadyPayload,
  containsNumberedListMarker,
  emptyPlumbingReportDraft,
  formatReportItems,
  HANDYMAN_NO_FORMAL_REPORT_NOTICE,
  parsePlumbingReportDraft,
  plumbingReportModules,
  reportAgencyCompanyName,
  resolveReportMode,
  SPECIALIST_LEAK_RANGE_LABEL,
  SPECIALIST_REFERRAL_WORDING,
} from "@/lib/platform/reports/plumbing/index";

function draft(overrides: Record<string, unknown> = {}) {
  return parsePlumbingReportDraft({
    ...emptyPlumbingReportDraft(new Date("2026-12-26T01:00:00.000Z")),
    jobId: "JOB-1001",
    propertySummary: "12 Test Street, Richmond",
    agencyCompanyName: "Barry Plant - Jane Gao",
    findingsSummary: "Moisture was found under the kitchen sink.",
    workCompleted: "Isolated the supply and replaced the leaking flexi hose.",
    recommendations: "Monitor the cupboard for 48 hours.",
    ...overrides,
  });
}

test("the module registry exposes the nine composable report modules", () => {
  assert.deepEqual(plumbingReportModules.map((module) => module.id), [
    "leak_investigation",
    "blocked_drain_cctv",
    "hot_water_service",
    "fixtures_tapware_toilet",
    "stormwater_roof_gutter",
    "specialist_partner_referral",
    "fence_gate_condition",
    "building_defects",
    "recommendations_compliance",
  ]);
  assert.equal(plumbingReportModules[0]?.fields.some((field) => field.key === "meterPressureIsolation"), true);
  assert.equal(plumbingReportModules[1]?.fields.some((field) => field.key === "cctvFindings"), true);
  assert.equal(plumbingReportModules[5]?.optional, true);
});

test("plumbing jobs default to a formal report and compose the selected modules", () => {
  const current = draft({
    trade: "plumbing",
    selectedModules: ["leak_investigation", "recommendations_compliance"],
  });
  assert.equal(current.reportMode, "formal");
  assert.equal(resolveReportMode("plumbing", false), "formal");
  const payload = buildDualPdfReadyPayload(current);
  assert.equal(payload.report.reportMode, "formal");
  assert.deepEqual(payload.report.sections.map((section) => section.moduleId), [
    "leak_investigation",
    "recommendations_compliance",
  ]);
  const reordered = parsePlumbingReportDraft({
    ...current,
    selectedModules: ["recommendations_compliance", "blocked_drain_cctv", "leak_investigation"],
  });
  assert.deepEqual(reordered.selectedModules, [
    "leak_investigation",
    "blocked_drain_cctv",
    "recommendations_compliance",
  ]);
  assert.equal(payload.dualPdfReady, true);
});

test("handyman jobs default to no formal report unless staff explicitly opts in", () => {
  const none = draft({ trade: "handyman", explicitFormalOverride: false, selectedModules: ["leak_investigation"] });
  assert.equal(none.reportMode, "none");
  const nonePayload = buildDualPdfReadyPayload(none);
  assert.equal(nonePayload.report.reportMode, "none");
  assert.equal(nonePayload.dualPdfReady, false);
  assert.equal(nonePayload.report.sections.length, 0);
  assert.equal(nonePayload.handymanNotice, HANDYMAN_NO_FORMAL_REPORT_NOTICE);
  assert.match(nonePayload.handymanNotice, /do not require a formal plumbing report/);

  const formal = draft({ trade: "handyman", explicitFormalOverride: true, selectedModules: ["recommendations_compliance"] });
  assert.equal(formal.reportMode, "formal");
  const formalPayload = buildDualPdfReadyPayload(formal);
  assert.equal(formalPayload.dualPdfReady, true);
  assert.equal(formalPayload.report.sections[0]?.moduleId, "recommendations_compliance");
});

test("specialist referral wording uses $550–$750 inc GST and never + GST", () => {
  const current = draft({
    selectedModules: ["specialist_partner_referral", "recommendations_compliance"],
  });
  const payload = buildDualPdfReadyPayload(current);
  const referral = payload.report.sections.find((section) => section.moduleId === "specialist_partner_referral");
  const wording = `${SPECIALIST_REFERRAL_WORDING}\n${referral?.fields.map((field) => field.value).join("\n")}\n${payload.report.specialistReferral.wording}`;
  assert.match(wording, /\$550–\$750 inc GST/);
  assert.equal(wording.includes("+ GST"), false);
  assert.equal(payload.locked.specialistRangeLabel, SPECIALIST_LEAK_RANGE_LABEL);
  assert.equal(payload.locked.specialistMinIncGstCents, 55000);
  assert.equal(payload.locked.specialistMaxIncGstCents, 75000);

  const rewritten = parsePlumbingReportDraft({
    ...current,
    sections: {
      ...current.sections,
      specialist_partner_referral: {
        referralNotes: "Partner fee $550–$750 + GST",
        indicativeRange: "$550–$750 + GST",
      },
    },
  });
  assert.equal(rewritten.sections.specialist_partner_referral?.indicativeRange, SPECIALIST_LEAK_RANGE_LABEL);
  assert.equal((rewritten.sections.specialist_partner_referral?.referralNotes ?? "").includes("+ GST"), false);
});

test("a single finding has no marker and multiple findings use bullets, never numbers", () => {
  assert.equal(formatReportItems(["Moisture under the sink"]), "Moisture under the sink");
  assert.equal(
    formatReportItems(["Moisture under the sink", "Weeping flexi hose"]),
    "• Moisture under the sink\n• Weeping flexi hose",
  );
  assert.equal(containsNumberedListMarker(formatReportItems(["One", "Two", "Three"])), false);
  const payload = buildDualPdfReadyPayload(draft({
    selectedModules: ["leak_investigation"],
    sections: {
      leak_investigation: {
        investigationNotes: "Kitchen cupboard was damp",
        meterPressureIsolation: "Meter ticked with taps closed\nIsolation valve held",
        moistureFindings: "High reading at the kickboard",
      },
    },
  }));
  const investigation = payload.report.sections[0]?.fields.find((field) => field.key === "investigationNotes");
  const meter = payload.report.sections[0]?.fields.find((field) => field.key === "meterPressureIsolation");
  assert.equal(investigation?.formatted, "Kitchen cupboard was damp");
  assert.equal(meter?.formatted, "• Meter ticked with taps closed\n• Isolation valve held");
  assert.equal(investigation?.formatted.startsWith("• "), false);
});

test("agency names keep the company only and strip the PM person", () => {
  assert.equal(reportAgencyCompanyName("Barry Plant - Jane Gao"), "Barry Plant");
  assert.equal(reportAgencyCompanyName("Barry Plant"), "Barry Plant");
  const current = draft({ agencyCompanyName: "Barry Plant - Jane Gao" });
  assert.equal(current.agencyCompanyName, "Barry Plant");
  assert.equal(buildDualPdfReadyPayload(current).report.agencyCompanyName, "Barry Plant");
});

test("snapshot hash is deterministic and the dual-PDF payload stays separate from tax invoices", () => {
  const current = draft({ selectedModules: ["leak_investigation", "recommendations_compliance"] });
  const first = buildDualPdfReadyPayload(current);
  const second = buildDualPdfReadyPayload(parsePlumbingReportDraft({ ...current }));
  assert.equal(first.snapshotHash, second.snapshotHash);
  assert.equal(first.snapshotHash.length, 64);
  assert.equal(first.documentKind, "plumbing_report");
  assert.equal(first.attachmentRole, "plumbing_report_pdf");
  assert.equal(first.companionAttachmentRole, "tax_invoice_pdf");
  assert.equal(first.mergeLayouts, false);
  assert.equal(first.livePdf, false);
  assert.equal(first.liveSend, false);
  assert.equal(first.writesDatabase, false);
  const changed = buildDualPdfReadyPayload(draft({
    selectedModules: ["leak_investigation", "recommendations_compliance"],
    findingsSummary: "A different finding.",
  }));
  assert.notEqual(changed.snapshotHash, first.snapshotHash);
});

test("the additive migration stays unapplied and names org_id separately from tenant", () => {
  const sql = readFileSync(new URL("../db/migrations/059_plumbing_reports.sql", import.meta.url), "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS platform\.plumbing_reports/);
  assert.match(sql, /org_id text NOT NULL DEFAULT 'oro'/);
  assert.match(sql, /legal_entity_id/);
  assert.match(sql, /agency_company_name/);
  assert.match(sql, /selected_modules_json/);
  assert.match(sql, /snapshot_hash/);
  assert.equal(/^\s*tenant_id\b/m.test(sql), false);
  assert.equal(/\bDROP\b/.test(sql), false);
  assert.match(sql, /does not apply it to Neon/);
});
