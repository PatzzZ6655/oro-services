import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { blankPlumbingReportEditorDraft,parsePlumbingReportDraft } from "@/lib/platform/reports/plumbing/draft";
import { chooseFieldReportDraft } from "@/lib/platform/reports/plumbing/field-draft-choice";

test("mobile report selection is explicit and independent of trade for a new attendance",()=>{
 const original=blankPlumbingReportEditorDraft(new Date("2027-01-01T00:00:00Z"));
 for(const trade of ["plumbing","handyman"] as const){
   const draft={...original,trade,explicitFormalOverride:false,reportPurpose:undefined};
   for(const purpose of ["service","assessment"] as const){
     const chosen=chooseFieldReportDraft(draft,0,purpose);
     assert.equal(chosen.reportPurpose,purpose);assert.equal(chosen.trade,trade);
     assert.equal(chosen.reportMode,"formal");assert.equal(chosen.explicitFormalOverride,true);
     assert.equal(parsePlumbingReportDraft(chosen).reportMode,"formal");
     assert.equal(chosen.workCompleted,draft.workCompleted);
     assert.equal(draft.reportPurpose,undefined);
   }
 }
 assert.throws(()=>chooseFieldReportDraft(original,0),/Choose the report type/);
 assert.throws(()=>chooseFieldReportDraft(original,-1,"service"),/version/);
});
test("late-created or previously saved draft is not overwritten by a new report type",()=>{
 const saved={...blankPlumbingReportEditorDraft(),reportPurpose:"assessment" as const,findingsSummary:"Recorded facts"};
 assert.equal(chooseFieldReportDraft(saved,2,"service"),saved);
 assert.equal(chooseFieldReportDraft(saved,2),saved);
});
test("no report returns to the work order without a load, save, or delete; supplement stays available",()=>{
 const screen=readFileSync(new URL("../src/components/jobs/field-report-draft-screen.tsx",import.meta.url),"utf8");
 assert.match(screen,/onClick=\{\(\)=>router.push\(back\)\}>No Report for now/);
 assert.match(screen,/onClick=\{\(\)=>void open\(selected,"service"\)\}/);
 assert.match(screen,/onClick=\{\(\)=>void open\(selected,"assessment"\)\}/);
 assert.match(screen,/original attendance date/);
 assert.match(screen,/expectedRevision:revision.current/);
 assert.match(screen,/attendanceDate:selected/);
 assert.match(screen,/chooseFieldReportDraft\(result.draft,result.revision,purpose\)/);
});
