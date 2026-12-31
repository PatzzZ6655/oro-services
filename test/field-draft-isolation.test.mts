import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { clearStoredLeaveDraft, leaveDraftKey, leaveDraftScopeKey, parseLeaveDraft, readLeaveSnapshot, readInvoiceHandoff, writeInvoiceHandoff, writeStoredLeaveDraft, type LeaveDraft } from "@/lib/jobs-app/leave-draft";
import { clearVisitIfMatches, leaveVisitForRequest, leaveVisitState, loadVisit, saveVisit, type ActiveVisit } from "@/lib/jobs-app/visit";
import { leaveNeedsServerVisit, pickOpenDeparture } from "@/lib/jobs-app/open-departure-pick";
import { clearLeaveNext, parseLeaveNext, readLeaveNext, writeLeaveNext } from "@/lib/jobs-app/next-visit";
import { scopedInvoiceDraftKey, invoiceDraftKey, invoiceDeskDraftKey } from "@/lib/jobs-app/invoice";

class MemoryStorage {
  private readonly data = new Map<string,string>();
  getItem(key:string){return this.data.get(key)??null;}
  setItem(key:string,value:string){this.data.set(key,value);}
  removeItem(key:string){this.data.delete(key);}
}
function withStores(run:(session:MemoryStorage)=>void) {
  const session=new MemoryStorage(), local=new MemoryStorage();
  const oldSession=Object.getOwnPropertyDescriptor(globalThis,"sessionStorage");
  const oldWindow=Object.getOwnPropertyDescriptor(globalThis,"window");
  Object.defineProperty(globalThis,"sessionStorage",{configurable:true,value:session});
  Object.defineProperty(globalThis,"window",{configurable:true,value:{localStorage:local}});
  try{run(session)}finally{
    if(oldSession)Object.defineProperty(globalThis,"sessionStorage",oldSession);else Reflect.deleteProperty(globalThis,"sessionStorage");
    if(oldWindow)Object.defineProperty(globalThis,"window",oldWindow);else Reflect.deleteProperty(globalThis,"window");
  }
}
const emoro={business:"emoro" as const,jobId:"11111111-1111-4111-8111-111111111111"};
const emporo={...emoro,business:"emporo" as const};
const other={business:"emoro" as const,jobId:"22222222-2222-4222-8222-222222222222"};
const draft=(scope:typeof emoro|typeof emporo,notes:string):LeaveDraft=>({
 ...scope,step:"details",checked:[],outcome:"return",notes,issues:"Fixture issue",photoCount:2,includeVoucher:false,includeReview:false,
});

test("switching job or brand keeps each leave draft independent, restores exact text, clears only the selected draft",()=>withStores(()=>{
 writeStoredLeaveDraft(draft(emoro,"A note \n"));
 writeStoredLeaveDraft(draft(emporo,"B note"));
 writeStoredLeaveDraft(draft(other,"Other note"));
 assert.equal(parseLeaveDraft(readLeaveSnapshot({...emoro,jobId:emoro.jobId.replace(/-/g,"")}))?.notes,"A note \n");
 assert.equal(parseLeaveDraft(readLeaveSnapshot(emporo))?.notes,"B note");
 clearStoredLeaveDraft(emoro);
 assert.equal(readLeaveSnapshot(emoro),"\0");
 assert.equal(parseLeaveDraft(readLeaveSnapshot(emporo))?.notes,"B note");
 assert.equal(parseLeaveDraft(readLeaveSnapshot(other))?.notes,"Other note");
}));

test("legacy drafts are migrated only if company and job are verified; ambiguous ones are retained",()=>withStores(session=>{
 const {business:_ignored,...legacy}=draft(emoro,"Legacy note");
 session.setItem(leaveDraftKey,JSON.stringify(legacy));
 assert.equal(readLeaveSnapshot(emoro,emporo),"\0");
 assert.equal(readLeaveSnapshot(other,emoro),"\0");
 assert.ok(session.getItem(leaveDraftKey));
 assert.equal(parseLeaveDraft(readLeaveSnapshot(emoro,emoro))?.notes,"Legacy note");
 assert.ok(session.getItem(leaveDraftScopeKey(emoro)));
 assert.equal(session.getItem(leaveDraftKey),null);
 assert.equal(readLeaveSnapshot(emporo),"\0");
}));

test("same job on another brand is not accepted or guessed, and an older visit cannot clear a newer visit",()=>withStores(()=>{
 const a:ActiveVisit={...emoro,address:"Fictional A",title:"Fixture A",departedAt:"2026-01-15T01:00:00Z"};
 const b:ActiveVisit={...emporo,address:"Fictional B",title:"Fixture B",departedAt:"2026-01-15T02:00:00Z"};
 assert.equal(leaveVisitForRequest(a,emporo.jobId,emporo.business),null);
 assert.equal(leaveNeedsServerVisit(a,emporo.jobId,emporo.business),true);
 assert.equal(leaveVisitState({visit:a,requestedJob:emporo.jobId,requestedBusiness:emporo.business,continuedStale:false}),"none");
 assert.equal(pickOpenDeparture([a,b],{jobId:a.jobId}),null);
 assert.equal(pickOpenDeparture([a,b],{jobId:b.jobId,business:"emporo"})?.business,"emporo");
 saveVisit(a);saveVisit(b);clearVisitIfMatches(a);
 assert.deepEqual(loadVisit(),b);
 clearVisitIfMatches(b);assert.equal(loadVisit(),null);
}));

test("return appointment, invoice handoff and invoice draft namespace are brand-scoped",()=>withStores(()=>{
 writeLeaveNext({...emoro,date:"2026-01-20",time:"09:00"});
 writeLeaveNext({...emporo,date:"2026-01-21",time:"10:00"});
 assert.equal(parseLeaveNext(readLeaveNext(emoro))?.date,"2026-01-20");
 clearLeaveNext(emoro);
 assert.equal(readLeaveNext(emoro),"\0");
 assert.equal(parseLeaveNext(readLeaveNext(emporo))?.date,"2026-01-21");
 writeInvoiceHandoff({...emoro,notes:"A",issues:"A issue",outcome:"complete"});
 writeInvoiceHandoff({...emporo,notes:"B",issues:"B issue",outcome:"complete"});
 assert.equal(readInvoiceHandoff(emoro.jobId,"emoro")?.notes,"A");
 assert.equal(readInvoiceHandoff(emporo.jobId,"emporo")?.notes,"B");
 assert.equal(readInvoiceHandoff(other.jobId,"emoro"),null);
 assert.notEqual(scopedInvoiceDraftKey(invoiceDraftKey,"emoro",emoro.jobId),scopedInvoiceDraftKey(invoiceDraftKey,"emporo",emporo.jobId));
 assert.notEqual(scopedInvoiceDraftKey(invoiceDeskDraftKey,"emoro",emoro.jobId),scopedInvoiceDraftKey(invoiceDraftKey,"emoro",emoro.jobId));
}));

test("the rendered workflow remounts by job and brand, hydrates after visit resolution, and guards lost files",()=>{
 const s=readFileSync(new URL("../src/components/jobs/leave-screen.tsx",import.meta.url),"utf8");
 assert.match(s,/<LeaveForRequest key=\{JSON.stringify\(\[requestedBusiness, requestedJob\]\)\}/);
 assert.match(s,/if \(!ready \|\| !fetchDone \|\| !visit \|\| hydratedKey === scopeKey\) return/);
 assert.match(s,/readLeaveSnapshot\(visit, initialVisit.current\)/);
 assert.match(s,/business: visit\?\.business/);
 assert.match(s,/writeStoredLeaveDraft\(currentDraft\(\)\)/);
 assert.match(s,/\[profileJobId, profileBusiness\]/);
 assert.match(s,/disabled=\{photosCleared && photos.length === 0\}/);
 assert.match(s,/Continue without these photos/);
 assert.match(s,/if \(!isBusiness\(requestedBusiness\)\) \{/);
 const inv=readFileSync(new URL("../src/components/jobs/invoice-wizard.tsx",import.meta.url),"utf8");
 assert.match(inv,/readInvoiceHandoff\(jobId, business\)/);
 assert.match(inv,/<InvoiceWizardForJob key=\{scopedInvoiceDraftKey/);
});
