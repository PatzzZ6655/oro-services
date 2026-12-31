import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { manualInvoiceContentReady, type InvoiceType } from "@/lib/jobs-app/invoice";

test("manual invoicing needs reviewed scope, not raw notes or a task label", () => {
  const empty={invoiceType:"general" as InvoiceType,primaryObjective:"",tasks:[{label:"Work",text:""}],scopeArea:"",depositObjective:""};
  assert.equal(manualInvoiceContentReady(empty),false);
  assert.equal(manualInvoiceContentReady({...empty,tasks:[{label:"Work",text:"Inspect fitting"}]}),true);
  assert.equal(manualInvoiceContentReady({...empty,primaryObjective:"Replace fixture"}),true);
  assert.equal(manualInvoiceContentReady({...empty,invoiceType:"deposit",depositObjective:"Materials for approved scope"}),true);
  assert.equal(manualInvoiceContentReady({...empty,invoiceType:"final",depositObjective:"Previous scope"}),false);
});

test("manual invoice editor does not invoke a model or overwrite any draft content", () => {
  const source=readFileSync(new URL("../src/components/jobs/invoice-wizard.tsx",import.meta.url),"utf8");
  const manual=source.slice(source.indexOf("function enterManually()"),source.indexOf("function createPayload()"));
  assert.match(manual,/patch\(\{ step: "edit", manualDraft: true \}\)/);
  assert.doesNotMatch(manual,/postJobs|fetch\(|createPayload|primaryObjective:|tasks:/);
  assert.match(source,/Original work notes \(reference only\)/);
  assert.match(source,/manualDraft && !manualInvoiceContentReady\(form\)/);
  assert.match(source,/Draft with AI \(optional\)/);
});

test("manual photo intake retains compressed attachments and typed details and skips OCR", () => {
  const source=readFileSync(new URL("../src/components/jobs/new-screen.tsx",import.meta.url),"utf8");
  const start=source.indexOf('if (mode === "manual")');
  const stop=source.indexOf("const form = new FormData()",start);
  assert.ok(start>0&&stop>start);
  const manual=source.slice(start,stop);
  assert.match(manual,/setReadyFiles\(compressed\)/);
  assert.match(manual,/tenantsAfterCapture\(tenants, tenantName, phone\)/);
  assert.match(manual,/setStep\("check"\);\s*return;/);
  assert.doesNotMatch(manual,/fetch\(|postJobs|setAddress\(|setDescription\(/);
  assert.match(source,/Continue without reading screenshots/);
});
