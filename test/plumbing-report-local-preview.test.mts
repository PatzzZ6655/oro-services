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

test("staff see two report types and optional photos and AI, without defaulting check outcomes",()=>{
 const ui=readFileSync(new URL("../src/components/jobs/plumbing-report-builder.tsx",import.meta.url),"utf8");
 assert.match(ui,/id:"service",title:"Service Report"/);
 assert.match(ui,/id:"assessment",title:"Assessment Report"/);
 assert.doesNotMatch(ui,/Diagnostic Report|Condition Report/);
 assert.match(ui,/aria-pressed=\{selected\}/);
 assert.match(ui,/Use suggested type/);
 assert.match(ui,/embedded \? embedded.initial.photos : \[\]/);
 assert.match(ui,/<details[\s\S]*<summary[^>]*>AI polish \(optional\)/);
 assert.match(ui,/Result not recorded/);
 assert.match(ui,/event.target.value!=="issue_noted"\)delete priorities/);
});

test("the onsite checklist uses module prompts, explicit results and required closeout without treating limits as passes",async()=>{
 const {reportChecklist,checklistGuide}=await import("@/lib/platform/reports/plumbing/checklist");
 const current=parsePlumbingReportDraft({...emptyPlumbingReportDraft(),selectedModules:["fixtures_tapware_toilet","recommendations_compliance"],checkResults:{fixtures_tapware_toilet:{tapware:"not_accessed",cisternToilet:"not_applicable",flexiHoses:"issue_noted"},recommendations_compliance:{verification:"not_tested",handover:"satisfactory"}}});
 const summary=reportChecklist(current);
 assert.equal(summary.total,6);
 assert.equal(summary.reviewed,4);
 assert.equal(summary.limited,3);
 assert.equal(summary.missing[0]?.needsNote,true);
 assert.equal(summary.ready,false);
 assert.match(checklistGuide("fixtures_tapware_toilet","flexiHoses")??"",/hose/);
 assert.equal(reportChecklist(parsePlumbingReportDraft({...current,selectedModules:["fixtures_tapware_toilet"]})).ready,false);
 const completed=parsePlumbingReportDraft({...current,sections:{fixtures_tapware_toilet:{flexiHoses:"Visible corrosion"}},checkResults:{...current.checkResults,fixtures_tapware_toilet:{...current.checkResults?.fixtures_tapware_toilet,trapsSeals:"not_tested"}}});
 assert.equal(reportChecklist(completed).ready,true);
 assert.equal(reportChecklist(completed).limited,4);
});

test("general work requires deliberate scope confirmation, not a guessed plumbing inspection",async()=>{
 const {reportChecklist}=await import("@/lib/platform/reports/plumbing/checklist");
 const input={...emptyPlumbingReportDraft(),selectedModules:["recommendations_compliance"],checkResults:{recommendations_compliance:{verification:"not_applicable",handover:"satisfactory"}}};
 assert.equal(reportChecklist(parsePlumbingReportDraft(input)).ready,false);
 assert.equal(reportChecklist(parsePlumbingReportDraft({...input,generalScopeConfirmed:true})).ready,true);
});

test("handyman assessments offer building-specific scope and never automatically assert engineering findings",async()=>{
 const {reportModuleAppliesToTrade}=await import("@/lib/platform/reports/plumbing/modules");
 const {checklistGuide,reportChecklist}=await import("@/lib/platform/reports/plumbing/checklist");
 for(const id of ["fence_gate_condition","building_defects"] as const){
   const current=parsePlumbingReportDraft({...emptyPlumbingReportDraft(),trade:"handyman",explicitFormalOverride:true,selectedModules:[id,"recommendations_compliance","leak_investigation"]});
   assert.deepEqual(current.selectedModules,[id,"recommendations_compliance"]);
   const printable=buildPrintablePlumbingReport(current);
   assert.equal(printable.title,"Maintenance Assessment Report");
   assert.match(printable.reportSubtitle??"",/condition assessment/);
   assert.match(printable.limitations,/does not establish structural adequacy/);
   assert.match(printable.sections.find(section=>section.moduleId==="recommendations_compliance")?.fields.find(field=>field.key==="limitations")?.value??"",/does not establish structural adequacy/);
   assert.equal(reportChecklist(current).total,6);
   assert.equal(reportChecklist(current).reviewed,0);
   assert.equal(reportModuleAppliesToTrade(id,"plumbing"),false);
   assert.ok(printable.sections[0]?.fields.every(field=>field.value==="Not recorded"));
 }
 assert.match(checklistGuide("building_defects","visibleCracking")??"",/No conclusion on structural adequacy/);
});

test("location records keep floor, room, measurements and photo references separate, with no assumed measurements",async()=>{
 const {blankReportLocation,reportLocationProblems,locationMeasurements}=await import("@/lib/platform/reports/plumbing/locations");
 const current=parsePlumbingReportDraft({...emptyPlumbingReportDraft(),trade:"handyman",explicitFormalOverride:true,selectedModules:["building_defects","fence_gate_condition","recommendations_compliance"],locationDetails:[
  {...blankReportLocation("loc-a","building_defects"),level:"First floor",area:"Master bedroom",element:"Wall",observation:"Visible crack",result:"issue_noted",measurementKind:"crack",measurements:{length:"125",width:"0.7"},noPhotoReason:"Not captured"},
  {...blankReportLocation("loc-b","fence_gate_condition"),level:"External",area:"Rear",element:"Fence panel",observation:"Visible lean",result:"issue_noted",measurementKind:"fence",measurements:{length:"2.4",height:"1.8"},noPhotoReason:"Unsafe access"}
 ]});
 assert.equal(reportLocationProblems(current).length,0);
 const records=buildPrintablePlumbingReport(current).locationDetails!;
 assert.equal(records.length,2);
 assert.deepEqual(locationMeasurements(records[0]),["Crack length: 125 mm (approx.)","Crack width: 0.7 mm (approx.)"]);
 assert.deepEqual(locationMeasurements(records[1]),["Affected length: 2.4 m (approx.)","Height: 1.8 m (approx.)"]);
 assert.ok(reportLocationProblems(current,[{...records[0],measurements:{length:"125 mm"}}]).some(p=>p.includes("positive measurements")));
 assert.ok(reportLocationProblems(current,[{...records[0],noPhotoReason:""}]).some(p=>p.includes("site photo")));
 assert.ok(reportLocationProblems(current,records,[{locationRecordId:"missing",fileId:"fixturephoto1001"}]).some(p=>p.includes("missing location")));
 assert.ok(reportLocationProblems(current,[{...records[0],noPhotoReason:""}],[{locationRecordId:"loc-b",fileId:"fixturephoto1001"}]).some(p=>p.includes("site photo")));
 assert.equal(reportLocationProblems(current,[{...records[0],noPhotoReason:""}],[{locationRecordId:"loc-a",fileId:"fixturephoto1001"}]).length,0);
});
