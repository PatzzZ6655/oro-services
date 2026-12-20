import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { statusOptions, type MainStatus } from "@/lib/job-status/map";
import {
  deskMainBar,
  deskMainLabels,
  deskMainShown,
  deskMainTone,
  deskRowShown,
  deskRowsForMain,
  deskRowsSorted,
  deskRowsWithStatus,
  deskStatusSortOrder,
  joinDeskRows,
  type DeskDoc,
  type DeskRow,
} from "@/lib/jobs-app/desk-list";

const today = "2026-12-20";

function quote(patch: Partial<DeskDoc> = {}): DeskDoc {
  return {
    pageId: "quote-1",
    jobId: "job-1",
    number: "EMB_Q_0091",
    docId: "doc-1",
    pdfUrl: "",
    ...patch,
  };
}

function joined(status: string, doc: DeskDoc | null = null): DeskRow {
  const rows = joinDeskRows(
    [{ jobId: "job-1", business: "emoro", address: "10 Cumberland Av, Balwyn North", title: "10 Cumberland Av, Balwyn North _Rear fence", status }],
    doc ? [doc] : [],
    [],
  );
  const row = rows[0];
  assert.ok(row);
  return row;
}

function view(row: Pick<DeskRow, "status" | "main" | "quote">) {
  const main = deskMainShown(row);
  return {
    main,
    storedMain: row.main,
    label: main ? deskMainLabels[main] : "",
    bar: main ? deskMainBar[main] : "bg-slate-300",
    tone: main ? deskMainTone[main] : "",
    filter: main,
    sort: main ? deskStatusSortOrder.indexOf(main) : 99,
  };
}

function assertSynced(row: DeskRow, expected: MainStatus | "") {
  const shown = view(row);
  assert.equal(shown.main, expected);
  assert.equal(shown.storedMain, expected);
  assert.equal(row.main, deskMainShown(row));
  if (expected) {
    assert.equal(shown.label, deskMainLabels[expected]);
    assert.equal(shown.bar, deskMainBar[expected]);
    assert.equal(shown.tone, deskMainTone[expected]);
    const filter = row.status === "Combined" ? "combined" : row.status === "Aftercare" || row.status.startsWith("Aftercare (") ? "aftercare" : expected;
    assert.equal(deskRowsForMain([row], filter).length, 1);
    assert.equal(deskRowsForMain([row], filter === "quoting" ? "in_progress" : "quoting").length, 0);
    assert.equal(shown.sort, deskStatusSortOrder.indexOf(expected));
  }
}

test("every stored status keeps the same label, colour bar, filter group, and sort bucket", () => {
  for (const option of statusOptions) {
    const row = joined(option.label);
    assertSynced(row, option.main);
  }
});

test("Variation 1 stays In Progress even when the quote is a fence quote", () => {
  const fence = joined("Variation 1", quote({ fenceQuote: true, docStatus: "Pending Approved (variation 1)" }));
  assertSynced(fence, "in_progress");
  assert.equal(fence.status, "Variation 1");
  assert.equal(deskMainLabels[fence.main || "in_progress"], "In Progress");
  assert.equal(deskMainBar[fence.main || "in_progress"], "bg-violet-600");
  assert.notEqual(deskMainBar[fence.main || "in_progress"], deskMainBar.quoting);

  const ordinary = joined("Variation 1", quote({ fenceQuote: false, docStatus: "Pending Approved (variation 1)" }));
  assertSynced(ordinary, "in_progress");

  const variationTwo = joined("Variation 2", quote({ fenceQuote: true }));
  assertSynced(variationTwo, "in_progress");
  assert.equal(variationTwo.status, "Variation 2");
});

test("Contacting Tenant 0 stays Contacting Tenant with or without an open quote", () => {
  const bare = joined("Contacting Tenant 0");
  const quoted = joined("Contacting Tenant 0", quote({ docStatus: "Quote Pending Approve" }));
  const fence = joined("Contacting Tenant 0", quote({ fenceQuote: true, docStatus: "Quote Pending Approve" }));
  assertSynced(bare, "contacting");
  assertSynced(quoted, "contacting");
  assertSynced(fence, "contacting");
  assert.equal(deskMainLabels.contacting, "Contacting Tenant");
  assert.notEqual(quoted.main, "quoting");
});

test("status sort keeps fence-quote Variation 1 with In Progress, not Quoting", () => {
  const quoting = joined("Quoting");
  const fence = { ...joined("Variation 1", quote({ fenceQuote: true })), jobId: "fence" };
  const contact = { ...joined("Contacting Tenant 0", quote({ docStatus: "Quote Pending Approve" })), jobId: "calvin" };
  const work = { ...joined("In Progress"), jobId: "work" };
  const sorted = deskRowsSorted(
    [
      { ...work, main: work.main },
      { ...contact, main: contact.main },
      { ...quoting, main: quoting.main },
      { ...fence, main: fence.main },
    ],
    "status",
    today,
  );
  assert.deepEqual(sorted.map((row) => row.jobId), ["job-1", "calvin", "work", "fence"]);
  assert.deepEqual(sorted.map((row) => row.main), ["quoting", "contacting", "in_progress", "in_progress"]);
});

test("changing a job status immediately updates main, colour bar, pill, filter, and sort", () => {
  const start = joined("Draft");
  assertSynced(start, "new");
  const quoting = deskRowsWithStatus([start], "job-1", "Quoting")[0];
  assert.ok(quoting);
  assert.equal(quoting.status, "Quoting");
  assertSynced(quoting, "quoting");

  const contacting = deskRowsWithStatus([quoting], "job-1", "Contacting Tenant 0")[0];
  assert.ok(contacting);
  assertSynced(contacting, "contacting");

  const fenceStart = joined("Variation 1", quote({ fenceQuote: true }));
  assertSynced(fenceStart, "in_progress");
  const stillVariation = deskRowsWithStatus([fenceStart], "job-1", "Variation 1")[0];
  assert.ok(stillVariation);
  assertSynced(stillVariation, "in_progress");
  const movedOn = deskRowsWithStatus([fenceStart], "job-1", "In Progress")[0];
  assert.ok(movedOn);
  assertSynced(movedOn, "in_progress");
  const backToQuote = deskRowsWithStatus([movedOn], "job-1", "Quoting")[0];
  assert.ok(backToQuote);
  assertSynced(backToQuote, "quoting");
});

test("marking a quote as a fence quote leaves Variation 1 in In Progress", () => {
  const before = joined("Variation 1", quote({ fenceQuote: false }));
  assertSynced(before, "in_progress");
  const after = deskRowShown({ ...before, quote: before.quote ? { ...before.quote, fenceQuote: true } : before.quote });
  assertSynced(after, "in_progress");
  assert.equal(after.status, "Variation 1");
});

test("the list, board, and drawer read the same stored main status", () => {
  const board = readFileSync(new URL("../src/components/jobs/desk-board.tsx", import.meta.url), "utf8");
  const desk = readFileSync(new URL("../src/components/jobs/desk-list.tsx", import.meta.url), "utf8");
  assert.equal(board.includes("fenceQuoteMainShown"), false);
  assert.equal(board.includes("fenceQuoteJobStatusShown"), false);
  assert.match(board, /deskMainBar\[row\.main\]/);
  assert.match(board, /deskMainLabels\[row\.main\]/);
  assert.match(board, /deskMainTone\[main\]/);
  assert.match(board, /deskMainLabels\[main\]/);
  assert.match(desk, /deskRowsWithStatus/);
  assert.match(desk, /deskRowShown/);
  assert.match(desk, /deskRowsShown/);
  assert.match(desk, /deskRowsForMain/);
  assert.match(desk, /deskRowsSorted/);
});
