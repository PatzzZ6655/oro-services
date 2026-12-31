import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { emptyPlumbingReportDraft, parsePlumbingReportDraft } from "@/lib/platform/reports/plumbing/draft";
import { buildPrintablePlumbingReport } from "@/lib/platform/reports/plumbing/printable";
import { buildDualPdfReadyPayload } from "@/lib/platform/reports/plumbing/payload";
import { handlePlumbingReportPost } from "@/lib/platform/reports/plumbing/handle";
import { plumbingReportSnapshotHash } from "@/lib/platform/reports/plumbing/snapshot";

test("local printable report equals the authoritative server report for both brands and handyman", async () => {
  const now = new Date("2026-01-15T01:00:00Z");
  for (const [billingEntity,trade,explicitFormalOverride] of [
    ["emoro","plumbing",false],["emporo","plumbing",false],["emoro","handyman",false],["emporo","handyman",true],
  ] as const) {
    const fixture = {
      ...emptyPlumbingReportDraft(now), billingEntity, trade, explicitFormalOverride,
      propertySummary: "  Fictional property  ",
      agencyCompanyName: "Fixture Agency - Fixture Person",
      findingsSummary: "  First finding\nSecond finding\n  ",
      selectedModules: ["recommendations_compliance","specialist_partner_referral"],
      sections: {
        specialist_partner_referral: { indicativeRange:"$1 plus GST", referralNotes:"$1 plus GST" },
      },
      reportNumber:"untrusted", reportMode:"formal",
      photos: [{id:"fixture-photo",caption:" Evidence ",evidenceNote:"  Note  ",moduleId:""}],
    };
    const normalized = parsePlumbingReportDraft(fixture, now);
    const printable = buildPrintablePlumbingReport(normalized);
    const result = await handlePlumbingReportPost({draft:fixture}, now);
    assert.equal(result.status,200);
    const server = result.body.payload as ReturnType<typeof buildDualPdfReadyPayload>;
    assert.deepEqual(printable,server.report);
    assert.equal(server.snapshotHash,plumbingReportSnapshotHash(server));
    assert.equal(printable.agencyCompanyName,"Fixture Agency");
    assert.equal(printable.findingsSummary,"First finding\nSecond finding");
    assert.notEqual(printable.reportNumber,"untrusted");
    assert.equal(server.liveSend,false);
    assert.equal(server.writesDatabase,false);
    // A draft sent after client normalization is still revalidated and identical.
    assert.deepEqual((await handlePlumbingReportPost({draft:normalized},now)).body.payload,server);
  }
});

test("the report editor updates locally without trim-on-keystroke or preview fetch", () => {
  const ui = readFileSync(new URL("../src/components/jobs/plumbing-report-builder.tsx",import.meta.url),"utf8");
  assert.match(ui,/setDraft\(\(current\) => \(\{ \.\.\.current, \.\.\.partial \}\)\)/);
  assert.match(ui,/const normalizedDraft = useMemo\(\(\) => parsePlumbingReportDraft\(\{ \.\.\.draft, photos \}\)/);
  assert.match(ui,/buildPrintablePlumbingReport\(normalizedDraft\)/);
  assert.doesNotMatch(ui,/useEffect|setTimeout|setPayload|getJobs|["']\/jobs\/api\/reports\/plumbing["']/);
  assert.doesNotMatch(ui,/snapshotHash/);
  assert.match(ui,/draft: normalizedDraft/);
});

test("explicit PDF, bundle and optional AI actions prevent concurrent attempts and stale edits", () => {
  const ui = readFileSync(new URL("../src/components/jobs/plumbing-report-builder.tsx",import.meta.url),"utf8");
  for (const action of ["polish","pdf","bundle"]) {
    assert.ok(ui.includes(`if (!beginAction("${action}")) return;`));
  }
  assert.match(ui,/if \(actionLock.current\) return false/);
  assert.match(ui,/actionLock.current = true/);
  assert.match(ui,/actionLock.current = false/);
  assert.match(ui,/<fieldset disabled=\{Boolean\(busy\)\}/);
  assert.match(ui,/setPhotos\(\(current\) => \[\.\.\.current, emptyPhoto\(current.length \+ 1\)\]\); setBundle\(null\)/);
  assert.match(ui,/\/jobs\/api\/reports\/plumbing\/pdf/);
  assert.match(ui,/\/jobs\/api\/reports\/plumbing\/bundle/);
  assert.match(ui,/\/jobs\/api\/reports\/plumbing\/polish/);
});
