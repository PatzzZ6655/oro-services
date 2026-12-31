import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { manualFormalQuoteFields } from "@/lib/jobs-app/quote-draft-text";

test("manual formal quote preserves reviewed scope and typed GST-exclusive price", () => {
  const quote=manualFormalQuoteFields({description:"  Replace fitting\nTest for leaks ",pricing:"one",totalEx:"100.00"});
  assert.ok(quote);
  assert.equal(quote.pricing,"one");
  assert.equal(quote.amount,"100.00");
  assert.equal(quote.optionB,"");
  assert.equal(quote.sections.serviceOverview,"Replace fitting\nTest for leaks");
  assert.equal(quote.sections.notes[0],"Total: $110.00 including GST.");
  assert.deepEqual(quote.sections.workItems.map(item=>item.desc),["","",""]);
  assert.equal(quote.sections.materials,"");
});

test("manual path refuses blank or invalid input and two-option selection rather than writing one price", () => {
  const valid={description:"Replace fitting",pricing:"one" as const,totalEx:"100"};
  assert.equal(manualFormalQuoteFields({...valid,description:" "}),null);
  assert.equal(manualFormalQuoteFields({...valid,totalEx:""}),null);
  assert.equal(manualFormalQuoteFields({...valid,totalEx:"100.123"}),null);
  assert.equal(manualFormalQuoteFields({...valid,pricing:"two"}),null);
});

test("real creation uses reviewed manual fields, not the TEST email route or an AI provider", () => {
  const source=readFileSync(new URL("../src/components/jobs/quote-wizard.tsx",import.meta.url),"utf8");
  const create=source.slice(source.indexOf("async function createFormalFromWords()"),source.indexOf("async function checkFormalDelivery()"));
  assert.match(create,/if \(!manualFields \|\| !createEnabled\) return/);
  assert.match(create,/mode: "quoteCreate"[\s\S]*\.\.\.manualFields/);
  assert.doesNotMatch(create,/quoteDraft|quoteSimple|quoteEmail|quoteSend/);
  assert.match(create,/setStep\("ready"\)/);
  assert.match(source,/testQuote && pricing === "one" \? <JobsButton[^>]*[\s\S]*?Write TEST email quote/);
  assert.match(source,/Optional drafting assistance/);
});

test("ready delivery reuses the existing verified PDF pair and never substitutes the typed amount", () => {
  const source=readFileSync(new URL("../src/components/jobs/quote-wizard.tsx",import.meta.url),"utf8");
  const check=source.slice(source.indexOf("async function checkFormalDelivery()"),source.indexOf("async function draft()"));
  assert.match(check,/mode: "quotePreview"/);
  assert.doesNotMatch(check,/mode: "quoteCreate"|quoteDraft|quoteSend|amount:|optionB:|prepareFormalPair\(/);
  assert.match(check,/typeof result\.bricks !== "boolean"/);
  assert.match(source,/offer === "formal" && deliveryChecked && !bricks \? formalPairPanel/);
  assert.match(source,/formalPairEnabled&&!testQuote&&offer==="formal"&&docId&&quoteId&&pricing==="one"&&!bricks/);
  assert.match(source,/docUrl && !formalPair \? <JobsButton/);
  assert.match(source,/const readyEmail = offer !== "formal" \|\| Boolean\(formalPair \|\| pdfUrl\)/);
});
