import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
const src=(name:string)=>readFileSync(new URL(`../src/components/jobs/${name}.tsx`,import.meta.url),"utf8");

test("only the normal work order adopts the shared navigation; sending review and invoice wizard stay isolated",()=>{
  const job=src("job-record-screen");
  assert.equal((job.match(/<WorkspaceFrame current="jobs">/g)??[]).length,1);
  assert.ok(job.indexOf("<InvoiceEmailReview")<job.indexOf("<WorkspaceFrame"));
  assert.ok(job.indexOf("<InvoiceWizard")<job.indexOf("<WorkspaceFrame"));
  assert.match(job,/<Screen title="Work order" compact wide back=\{<BackLink href=\{backHref\}/);
  assert.match(job,/businessLabel\(business\)/);
  assert.match(job,/job\.address \|\| job\.title/);
  assert.match(job,/mapsHref\(job.address\)/);
  assert.match(job,/withoutScreenshotNote\(job.description\)/);
});

test("current next action stays visible, remaining steps are reachable and vacant warning is never collapsed",()=>{
  const job=src("job-record-screen");
  const next=src("next-step-card");
  assert.match(job,/<NextStepCard\s+compact/);
  assert.match(next,/compact && showAction \? view.items.find\(\(item\) => item.id === view.action\?\.id\)/);
  assert.match(next,/renderItem\(focusItem\)/);
  assert.match(next,/item.state === "next" && item.id === view.action\?\.id && item.href === view.action.href/);
  assert.match(next,/representedByPrimary \? null : departLink/);
  assert.match(next,/!canSkip && !canConfirmSms && !item.redo/);
  assert.match(next,/Other steps \(\{otherItems.length\}\)/);
  assert.match(next,/otherItems.map\(renderItem\)/);
  assert.match(next,/view.items.map\(renderItem\)/);
  assert.ok(job.indexOf("{!vacantAccess && guide ? <p")<job.indexOf(">Change status</summary>"));
  assert.ok(job.indexOf("{workspace === \"work\" && vacantAccess")<job.indexOf("<NextStepCard"));
  assert.match(job,/guidedNext\(job.status, true\)\?\.text/);
  assert.match(job,/job\.vacant \|\| family\?\.access === "vacant"/);
  assert.match(job,/preset=\{guide.nextStatus\}/);
  assert.match(job,/id="confirmChase"/);
  assert.match(next,/onSkip\(item.id\)/);
  assert.match(next,/<MessageSentButton/);
});
