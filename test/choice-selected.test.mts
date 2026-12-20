import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { choiceButtonClass } from "../src/components/jobs/choice-style";

test("selected option buttons use a black fill distinct from the idle choice", () => {
  const deskOn = choiceButtonClass(true, "desk");
  const deskOff = choiceButtonClass(false, "desk");
  const jobsOn = choiceButtonClass(true, "jobs");
  const jobsOff = choiceButtonClass(false, "jobs");
  assert.match(deskOn, /choice-on/);
  assert.match(deskOn, /bg-black/);
  assert.match(deskOn, /text-white/);
  assert.equal(deskOff.includes("choice-on"), false);
  assert.equal(deskOff.includes("bg-black"), false);
  assert.match(jobsOn, /choice-on/);
  assert.match(jobsOn, /bg-black/);
  assert.match(jobsOn, /text-white/);
  assert.equal(jobsOff.includes("bg-black"), false);
});

test("choosing an invoice type records the choice and still waits for Continue", () => {
  const wizard = readFileSync(new URL("../src/components/jobs/invoice-wizard.tsx", import.meta.url), "utf8");
  assert.match(wizard, /What kind of invoice is this\?/);
  assert.match(wizard, /aria-pressed=\{form\.invoiceType === type\}/);
  assert.match(wizard, /onClick=\{\(\) => \{ if \(!off\) patch\(\{ invoiceType: type \}\); \}\}/);
  assert.equal(wizard.includes("patch({ invoiceType: type, step:"), false);
  assert.match(wizard, /onClick=\{loadContext\}/);
  assert.match(wizard, />\s*Continue\s*</);
  assert.match(wizard, /choiceButtonClass\(on, desk \? "desk" : "jobs", off\)/);
  assert.match(wizard, /bg-black text-white|choiceButtonClass/);
});

test("desktop Details panel keeps a selected choice black", () => {
  const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");
  assert.match(css, /:not\(\.choice-on\)/);
  assert.match(css, /\.desk-panel button\.choice-on/);
  assert.match(css, /background: #000/);
});

test("other option groups keep a visible selected state", () => {
  const quote = readFileSync(new URL("../src/components/jobs/quote-wizard.tsx", import.meta.url), "utf8");
  const email = readFileSync(new URL("../src/components/jobs/invoice-email.tsx", import.meta.url), "utf8");
  const desk = readFileSync(new URL("../src/components/jobs/desk-list.tsx", import.meta.url), "utf8");
  const docs = readFileSync(new URL("../src/components/jobs/doc-list.tsx", import.meta.url), "utf8");
  const mute = readFileSync(new URL("../src/components/jobs/tenant-mute.tsx", import.meta.url), "utf8");
  assert.match(quote, /aria-pressed=\{kind === "rough"\}/);
  assert.match(quote, /variant=\{kind === "rough" \? "solid" : "outline"\}/);
  assert.match(quote, /aria-pressed=\{pricing === "one"\}/);
  assert.match(email, /choiceButtonClass\(variant === "complete", "desk"\)/);
  assert.match(email, /aria-pressed=\{variant === "complete"\}/);
  assert.match(desk, /choice-on bg-black text-white/);
  assert.equal(desk.includes("border-brand-navy bg-brand-navy"), false);
  assert.match(docs, /choice-on bg-black text-white|choice-on border-black bg-black text-white/);
  assert.match(mute, /choiceButtonClass\(on, "desk"\)/);
  assert.match(mute, /aria-pressed=\{Boolean\(phoneMuted\)\}/);
});
