import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { invoiceWorkspaceClose, invoiceWorkspaceStages } from "@/lib/jobs-app/invoice-workspace";

const source = (file: string) => readFileSync(new URL("../src/components/jobs/" + file + ".tsx", import.meta.url), "utf8");

test("invoice editor refuses close while working, asks before discarding edits and closes cleanly on the finished screen", () => {
  assert.equal(invoiceWorkspaceClose({ step: "edit", busy: true, dirty: true }), "busy");
  assert.equal(invoiceWorkspaceClose({ step: "edit", busy: false, dirty: true }), "confirm");
  assert.equal(invoiceWorkspaceClose({ step: "type", busy: false, dirty: false }), "close");
  assert.equal(invoiceWorkspaceClose({ step: "ready", busy: false, dirty: false }), "close");
  assert.deepEqual(invoiceWorkspaceStages.map(s => s.id), ["type", "context", "dictate", "edit", "ready"]);
});

test("desktop uses a single wide modal editor and one-click open without creating a document", () => {
  const desk = source("desk-list");
  const dialog = source("invoice-workspace-dialog");
  const wizard = source("invoice-wizard");
  const board = source("desk-board");
  assert.match(desk, /<InvoiceWorkspaceDialog/);
  assert.equal((desk.match(/<InvoiceWizard\b/g) ?? []).length, 1);
  assert.match(desk, /onClick=\{\(\) => \{ setInvoiceOpen\(true\); setCreatedInvoice\(null\); \}\}>Create Tax Invoice<\/button>/);
  assert.doesNotMatch(desk, /setInvoiceAsk/);
  assert.match(desk, /draftKey=\{invoiceDeskDraftKey\}/);
  assert.match(desk, /hideEmail/);
  assert.match(desk, /inWorkspace/);
  assert.match(dialog, /createPortal\(/);
  assert.match(dialog, /node\.showModal\(\)/);
  assert.match(dialog, /60vw/);
  assert.match(dialog, /overflow-y-auto/);
  assert.match(dialog, /onCancel=\{\(event\) => \{ event\.preventDefault\(\); requestClose\(\);/);
  assert.match(dialog, /disabled=\{state\.busy\}/);
  assert.match(board, /!document\.querySelector\("dialog\[data-invoice-workspace\]\[open\]"\)/);
  assert.match(wizard, /onWorkspaceState\?\.\(\{ step: form\.step, busy: Boolean\(busy\), dirty: workspaceDirty \}\)/);
  assert.match(wizard, /if \(inWorkspace\) return/);
  assert.match(wizard, /if \(desk\) return/);
  assert.match(wizard, /return <Screen title="Tax invoice"/);
});
