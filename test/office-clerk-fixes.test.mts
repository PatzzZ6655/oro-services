import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { invoiceRowFromNotion, quoteRowFromNotion, quoteStatusChip } from "@/lib/jobs-app/doc-list";
import { amountShown, invoiceAmountInc, quoteAmountInc } from "@/lib/jobs-app/notion-money";
import { categoryDisplayLabel, categoryGroupKey } from "@/lib/jobs-app/notes-library";
import { statusDisplayLabel } from "@/lib/jobs-app/status-display";

test("quote pending approval is not treated as accepted", () => {
  assert.equal(quoteStatusChip("Quote Pending Approve"), "Pending approval");
  assert.equal(quoteStatusChip("Quote (Approved)"), "Accepted");
  assert.equal(statusDisplayLabel("Quote Pending Approve"), "Pending approval");
});

test("amounts fall back to the stored ex GST figure when the inc GST formula is blank", () => {
  assert.equal(quoteAmountInc({ "Quoted Amount": { number: 100 } }), "110.00");
  assert.equal(invoiceAmountInc({ "Invoice Amount (Exc.GST)": { number: 200 } }), "220.00");
  assert.equal(invoiceAmountInc({ "50% Invoice Amount (inc GST)": { formula: { number: 55 } } }, "deposit"), "55.00");
  assert.equal(amountShown(""), "Amount missing");
  const quote = quoteRowFromNotion({
    id: "q1",
    properties: { Job: { relation: [{ id: "job" }] }, "Quote ID": { title: [{ plain_text: "EMB_Q_0091" }] }, "Quoted Amount": { number: 80 }, Status: { select: { name: "Quote Pending Approve" } } },
  }, "emoro");
  assert.equal(quote?.amountInc, "88.00");
  assert.equal(quote?.chip, "Pending approval");
  const invoice = invoiceRowFromNotion({
    id: "i1",
    properties: { Job: { relation: [{ id: "job" }] }, "Invoice ID": { title: [{ plain_text: "EMB_INV_0200" }] }, "Invoice Amount (Exc.GST)": { number: 50 }, Status: { select: { name: "Draft" } } },
  }, "emoro");
  assert.equal(invoice?.amountInc, "55.00");
});

test("library category labels are consistent without changing the stored key used for edits", () => {
  assert.equal(categoryDisplayLabel("bathroom leak"), "Bathroom Leak");
  assert.equal(categoryGroupKey("Bathroom leak"), categoryGroupKey("bathroom leak"));
});

test("office screens search jobs, open details from the address, and keep risky actions confirmed", () => {
  const list = readFileSync(new URL("../src/app/jobs/list/page.tsx", import.meta.url), "utf8");
  const desk = readFileSync(new URL("../src/components/jobs/desk-list.tsx", import.meta.url), "utf8");
  const board = readFileSync(new URL("../src/components/jobs/desk-board.tsx", import.meta.url), "utf8");
  const docs = readFileSync(new URL("../src/components/jobs/doc-list.tsx", import.meta.url), "utf8");
  const home = readFileSync(new URL("../src/components/jobs/home-screen.tsx", import.meta.url), "utf8");
  const calendar = readFileSync(new URL("../src/components/jobs/calendar-screen.tsx", import.meta.url), "utf8");
  const status = readFileSync(new URL("../src/components/jobs/status-catch-up.tsx", import.meta.url), "utf8");
  assert.match(list, /title: "Jobs"/);
  assert.match(list, /Loading jobs/);
  assert.match(desk, /Search address, customer, or number/);
  assert.equal(desk.includes("Quotes and invoices"), false);
  assert.equal(desk.includes("New job"), false);
  assert.match(board, /onOpen\(\)/);
  assert.match(board, /Open in Maps/);
  assert.match(board, /showMaps=\{false\}/);
  assert.match(board, /max-w-3xl/);
  assert.match(docs, /amountShown/);
  assert.match(docs, /No PDF/);
  assert.match(docs, /Same number on another row/);
  assert.match(docs, /deskConfirmAsk\("Mark as paid"\)/);
  assert.match(docs, /deskConfirmAsk\("Undo paid"\)/);
  assert.equal(docs.includes("Create Tax Invoice"), false);
  assert.match(home, />Depart</);
  assert.match(calendar, /DeskNav/);
  assert.match(status, /statusDisplayLabel/);
  assert.equal(status.includes("Overdued</option>"), false);
});
