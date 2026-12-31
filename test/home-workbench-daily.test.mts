import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { invoiceMoneySummary } from "@/lib/jobs-app/notion-money";

test("money owed excludes drafts, written-off debt, refunds, paid and void invoices; only sent missing amounts count", () => {
  const rows=[
    {chip:"Sent",status:"Sent (Final Tax Invoice)",paidAt:"",amountInc:"110.00"},
    {chip:"Overdue",status:"Overdue",paidAt:"",amountInc:"220.00"},
    {chip:"Draft",status:"Draft",paidAt:"",amountInc:"990.00"},
    {chip:"Sent",status:"Bad Debt",paidAt:"",amountInc:"777.00"},
    {chip:"Sent",status:"Refund",paidAt:"",amountInc:"-88.00"},
    {chip:"Sent",status:"Voided",paidAt:"",amountInc:"55.00"},
    {chip:"Paid",status:"Paid (Deposit)",paidAt:"",amountInc:""},
    {chip:"Draft",status:"Draft",paidAt:"",amountInc:""},
    {chip:"Sent",status:"Sent (Final Tax Invoice)",paidAt:"",amountInc:""},
  ];
  assert.deepEqual(invoiceMoneySummary(rows),{unpaid:"$330.00",overdue:"$220.00",missing:1,ranged:0});
});

test("daily page distinguishes failed reads from valid emptiness and never silently truncates the work queue", () => {
  const home=readFileSync(new URL("../src/components/jobs/home-screen.tsx",import.meta.url),"utf8");
  assert.match(home,/jobs && !jobsFailed && waiting.length === 0/);
  assert.match(home,/Could not refresh\. Last available jobs shown/);
  assert.match(home,/Search data unavailable/);
  assert.match(home,/showAllWaiting \? waiting : waiting\.slice\(0, 12\)/);
  assert.match(home,/Show all \$\{waiting.length\} jobs/);
  assert.match(home,/if \(jobLoad.current\) return jobLoad.current/);
  assert.match(home,/if \(moneyLoad.current\) return moneyLoad.current/);
  assert.match(home,/summary.missing > 0 && \(data.remaining \?\? 1\) > 0/);
  assert.match(home,/aria-label="Quick work navigation"/);
  assert.match(home,/>More tools<\/summary>/);
});

test("home contact gates respect hardware-neutral per-job phone/email mutes and fail closed if unavailable", async () => {
  const { verifiedNoteContacts }=await import("@/lib/jobs-app/verified-note-contacts");
  const id="11111111111141118111111111111111",other="22222222222242228222222222222222";
  const jobs=[{jobId:id,tenantPhone:"0491 570 006",tenantEmail:"fixture@example.test"},{jobId:other,tenantPhone:"0491 570 006",tenantEmail:"fixture@example.test"}];
  const query:import("@/lib/jobs/queries").Query=async()=>[
    {job_id:"11111111-1111-4111-8111-111111111111",kind:"phone",value:"+61491570006"},
    {job_id:id,kind:"email",value:"FIXTURE@example.test"},
  ] as never[];
  const result=await verifiedNoteContacts(jobs,query);
  assert.deepEqual(result.map(x=>[x.jobId,x.tenantPhone,x.tenantEmail]),[[id,"",""],[other,"0491 570 006","fixture@example.test"]]);
  assert.ok((await verifiedNoteContacts(jobs,null)).every(x=>!x.tenantPhone&&!x.tenantEmail));
  const route=readFileSync(new URL("../src/app/jobs/api/notes/jobs/route.ts",import.meta.url),"utf8");
  assert.match(route,/neonOnlyOn\(\) \? await verifiedNoteContacts/);
});
