import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import {dailyQueueScope} from "@/lib/jobs-app/daily-queue-scope";
import {jobWorkspaceBack,jobWorkspaceHref,jobWorkspaceInitialSection} from "@/lib/jobs-app/job-workspace-route";

test("daily queue separates explicit fixtures and incomplete records without treating a street name as a test", () => {
  assert.equal(dailyQueueScope({title:"Test_ synthetic fixture",address:"123 Fictional Road",status:"In Progress"}),"test");
  assert.equal(dailyQueueScope({title:"Customer TEST",customer:"TEST",address:"1 Example Rd",status:"New Work Order"}),"test");
  assert.equal(dailyQueueScope({title:"TEST AVENUE plumbing repair",address:"Test Avenue",status:"In Progress"}),"work"); // a real Test Avenue address is not a fixture
  assert.equal(dailyQueueScope({title:"Repair at Test Street",address:"Test Street",status:"In Progress"}),"work");
  assert.equal(dailyQueueScope({title:"Real maintenance",address:"1 Example Road",status:""}),"review");
  assert.equal(dailyQueueScope({title:"Real maintenance",address:"",status:"Scheduled"}),"review");
  assert.equal(dailyQueueScope({title:"Real maintenance",address:"1 Example Road",status:"Scheduled"}),"work");
});

test("primary job action precedes optional step history, and origin is restricted to a known page", () => {
  const job=readFileSync(new URL("../src/components/jobs/job-record-screen.tsx",import.meta.url),"utf8");
  assert.ok(job.indexOf("<NextStepCard") < job.indexOf("<StepsBoard"));
  assert.match(job,/<summary[^>]*>Step history and checklist<\/summary>/);
  assert.match(job,/jobWorkspaceBack\(origin, business\)/);
  const home=readFileSync(new URL("../src/components/jobs/home-screen.tsx",import.meta.url),"utf8");
  assert.match(home,/Records to verify \(\{incomplete.length\}\)/);
  assert.match(home,/Test jobs \(\{testWaiting.length\}\)/);
  assert.ok(home.indexOf("Find a job") < home.indexOf(">To do<"));
  assert.match(home,/jobByKey\.get/);
  assert.match(home,/href=\{actions\.href\} \{\.\.\.\(actions\.href\.startsWith\("\/jobs\/job\/"\) \? \{\}/);
});

test("step logging and undo share one synchronous action gate and show confirmed feedback", () => {
  const board=readFileSync(new URL("../src/components/jobs/steps-board.tsx",import.meta.url),"utf8");
  assert.equal((board.match(/withExclusiveAction\(actionLock/g)??[]).length,2);
  assert.match(board,/if \(!saved.log\) throw/);
  assert.match(board,/role="status"[^>]*>Saving…/);
  assert.match(board,/disabled=\{saving\} onClick=\{\(\) => void undo/);
  assert.match(board,/deskStepChangeNote\(change\)/);
});

test("job workspace keeps existing operations and guards in three responsive panels without remounting hidden forms", () => {
  const job=readFileSync(new URL("../src/components/jobs/job-record-screen.tsx",import.meta.url),"utf8");
  const nav=readFileSync(new URL("../src/components/jobs/job-workspace-nav.tsx",import.meta.url),"utf8");
  for (const id of ["work","documents","contacts"]) {
    assert.match(job,new RegExp(`id="job-workspace-${id}"`));
    assert.match(job,new RegExp(`workspace === "${id}" \\? "`));
  }
  assert.match(nav,/aria-pressed=\{current === item.id\}/);
  assert.match(job,/min-\[1100px\]:grid-cols/);
  const work=job.slice(job.indexOf('id="job-workspace-work"'),job.indexOf('id="job-workspace-documents"'));
  const docs=job.slice(job.indexOf('id="job-workspace-documents"'),job.indexOf('id="job-workspace-contacts"'));
  const contacts=job.slice(job.indexOf('id="job-workspace-contacts"'),job.indexOf("function QuoteEntry"));
  for(const key of ["<NextStepCard","<StepsBoard","<StatusCatchUp","keyEmail","Text this job"]) assert.ok(work.includes(key),key);
  for(const key of ["HistoricalFinancialPanel","QuoteEntry","updateQuote","invoiceLive","financialReview","setInvoiceOpen"]) assert.ok(docs.includes(key),key);
  for(const key of ["ContactRow","Add contact","neighbourEmail","onRemove","onMute"]) assert.ok(contacts.includes(key),key);
  assert.ok(job.indexOf("<CallReturnPrompt") < job.indexOf('id="job-workspace-work"'));
  assert.match(job,/withExclusiveAction\(jobActionLock/);
  assert.match(job,/Saved, but the job could not refresh/);
});
test("shared daily navigation preserves every original destination while grouping specialist and document tools", () => {
  const source=readFileSync(new URL("../src/components/jobs/desk-nav.tsx",import.meta.url),"utf8");
  for(const href of ["/jobs","/jobs/list","/jobs/workbench","/jobs/sweep","/jobs/quotes","/jobs/invoices","/jobs/reports/plumbing","/jobs/calendar","/jobs/library"]) assert.ok(source.includes(`href: "${href}"`),href);
  assert.match(source,/group: "documents"/);
  assert.match(source,/group: "more"/);
  const home=readFileSync(new URL("../src/components/jobs/home-screen.tsx",import.meta.url),"utf8");
  assert.match(home,/<WorkspaceFrame current="today"/);
  const workbench=readFileSync(new URL("../src/components/jobs/workbench-screen.tsx",import.meta.url),"utf8");
  assert.match(workbench,/<WorkspaceFrame current=\{tab === "review" \? "review" : "workbench"\}/);
});


test("links preserve company and return to the known source, never an arbitrary redirect", () => {
  assert.equal(jobWorkspaceHref("sample-id","emporo","invoices"),"/jobs/job/sample-id?business=emporo&from=invoices");
  assert.equal(jobWorkspaceHref("sample-id","emoro","list"),"/jobs/job/sample-id?business=emoro&from=list");
  assert.equal(jobWorkspaceHref("","emoro","quotes"),"");
  assert.equal(jobWorkspaceBack("invoices","emporo"),"/jobs/invoices?business=emporo");
  assert.equal(jobWorkspaceBack("review","emoro"),"/jobs/workbench?tab=review");
  assert.equal(jobWorkspaceBack("https://example.test","emoro"),"/jobs");
  assert.equal(jobWorkspaceInitialSection("invoices"),"documents");
  assert.equal(jobWorkspaceInitialSection("quotes"),"documents");
  assert.equal(jobWorkspaceInitialSection("review"),"work");
});
