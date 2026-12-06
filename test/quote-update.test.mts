import assert from "node:assert/strict";
import test from "node:test";
import { quoteDepositFinalRequests, quoteFiguresFromText } from "@/lib/jobs-app/quote-doc";
import { shadowDisplay } from "@/lib/platform/billing/list";
import { depositFinalDecision, inclHalf, replaceDerivedTotals, sameMoney } from "@/lib/platform/billing/money";

function paragraph(start: number, text: string) {
  return {
    startIndex: start,
    endIndex: start + text.length,
    paragraph: { elements: [{ startIndex: start, endIndex: start + text.length, textRun: { content: text } }] },
  };
}

test("deposit and final follow the new incl-GST total only when the Doc still has the old 50% split", () => {
  assert.deepEqual(inclHalf("660"), { depositInc: "330.00", finalInc: "330.00" });
  assert.deepEqual(inclHalf("10.01"), { depositInc: "5.01", finalInc: "5.00" });
  assert.equal(sameMoney("$ 275", "275.00"), true);
  const updated = depositFinalDecision({
    docDeposit: "275",
    docFinal: "275",
    previousAmounts: ["660.00", "550"],
    nextInc: "660",
  });
  assert.equal(updated.rewrite, true);
  assert.equal(updated.depositInc, "330.00");
  assert.equal(updated.finalInc, "330.00");
  const edited = depositFinalDecision({
    docDeposit: "200",
    docFinal: "350",
    previousAmounts: ["660.00", "550"],
    nextInc: "660",
  });
  assert.equal(edited.rewrite, false);
  assert.equal(edited.depositInc, "200");
  assert.equal(edited.finalInc, "350");
  const current = depositFinalDecision({
    docDeposit: "$ 330",
    docFinal: "$ 330",
    previousAmounts: ["660"],
    nextInc: "660",
  });
  assert.equal(current.rewrite, false);
  const afterNotesUpdated = depositFinalDecision({
    docDeposit: "275",
    docFinal: "275",
    previousAmounts: ["660.00"],
    nextInc: "660",
    labeledHalf: true,
  });
  assert.equal(afterNotesUpdated.rewrite, true);
  assert.equal(afterNotesUpdated.depositInc, "330.00");
  assert.equal(afterNotesUpdated.finalInc, "330.00");
  const handEditedHalfRow = depositFinalDecision({
    docDeposit: "200",
    docFinal: "460",
    previousAmounts: ["660.00"],
    nextInc: "660",
    labeledHalf: true,
  });
  assert.equal(handEditedHalfRow.rewrite, false);
  assert.equal(handEditedHalfRow.depositInc, "200");
});

test("a 50% column between the label and the amount is still the deposit", () => {
  const text = [
    "Quote No: TEST_Q_S006",
    "Estimated Total (excl. GST):",
    "$ 600",
    "ESTIMATED TOTAL (incl. GST):",
    "$ 660",
    "Deposit",
    "50%",
    "$275",
    "Final Payment",
    "50%",
    "$275",
  ].join("\n");
  const figures = quoteFiguresFromText(text);
  assert.equal(figures.amountEx, "600");
  assert.equal(figures.amountInc, "660");
  assert.equal(figures.depositInc, "275");
  assert.equal(figures.finalInc, "275");
  assert.equal(figures.depositLabeledHalf, true);
  assert.equal(figures.finalLabeledHalf, true);
  const oneCell = quoteFiguresFromText("Deposit 50% $275\nFinal Payment 50% $275");
  assert.equal(oneCell.depositInc, "275");
  assert.equal(oneCell.finalInc, "275");
});

test("billing shadow and the job page use the acceptance event, not the draft column", () => {
  const shown = shadowDisplay({ number: "", note: "TEST_Q_S002", status: "draft", accepted: true, sent: false });
  assert.equal(shown.number, "TEST_Q_S002");
  assert.equal(shown.status, "accepted");
  assert.equal(shown.status || "Draft", "accepted");
});

test("saved notes replace an old generated total and leave the rest of the text", () => {
  const sections = {
    scope: "Supply and install a kitchen mixer tap.",
    notes: ["Total: $550.00 including GST.", "Access through the side gate."],
    emailText: "The work is listed above.\nTotal: $550.00 including GST.",
  };
  const next = replaceDerivedTotals(sections, "Total: $660.00 including GST.") as typeof sections;
  assert.equal(next.scope, sections.scope);
  assert.equal(next.notes[1], "Access through the side gate.");
  assert.equal(next.notes[0], "Total: $660.00 including GST.");
  assert.match(next.emailText, /Total: \$660\.00 including GST\./);
  assert.equal(next.emailText.includes("550"), false);
});

test("only the deposit and final amounts are rewritten in the Doc", () => {
  const doc = {
    body: {
      content: [
        {
          table: {
            tableRows: [
              { tableCells: [{ content: [paragraph(10, "First Hour Rate\n")] }, { content: [paragraph(40, "$ 275\n")] }] },
              { tableCells: [{ content: [paragraph(80, "Deposit — Due upon acceptance.\n")] }, { content: [paragraph(130, "$ 275\n")] }] },
              { tableCells: [{ content: [paragraph(160, "Final Payment — Due on completion.\n")] }, { content: [paragraph(220, "$ 275\n")] }] },
            ],
          },
        },
      ],
    },
  };
  const requests = quoteDepositFinalRequests(doc, { depositFrom: "275", finalFrom: "275", depositTo: "330.00", finalTo: "330.00" });
  const ranges = requests.flatMap((request) => ("deleteContentRange" in request ? [request.deleteContentRange.range] : []));
  assert.deepEqual(ranges, [
    { startIndex: 220, endIndex: 225 },
    { startIndex: 130, endIndex: 135 },
  ]);
  const inserted = requests.flatMap((request) => ("insertText" in request ? [request.insertText.text] : []));
  assert.deepEqual(inserted, ["$ 330", "$ 330"]);
  assert.equal(JSON.stringify(requests).includes("40"), false);
  const split = {
    body: {
      content: [
        {
          table: {
            tableRows: [
              { tableCells: [{ content: [paragraph(10, "Deposit\n")] }, { content: [paragraph(30, "50%\n")] }, { content: [paragraph(50, "$275\n")] }] },
              { tableCells: [{ content: [paragraph(80, "Final Payment\n")] }, { content: [paragraph(110, "50%\n")] }, { content: [paragraph(130, "$275\n")] }] },
              { tableCells: [{ content: [paragraph(160, "First Hour Rate\n")] }, { content: [paragraph(190, "$275\n")] }] },
            ],
          },
        },
      ],
    },
  };
  const splitRequests = quoteDepositFinalRequests(split, { depositFrom: "275", finalFrom: "275", depositTo: "330.00", finalTo: "330.00" });
  const splitRanges = splitRequests.flatMap((request) => ("deleteContentRange" in request ? [request.deleteContentRange.range] : []));
  assert.deepEqual(splitRanges, [
    { startIndex: 130, endIndex: 134 },
    { startIndex: 50, endIndex: 54 },
  ]);
  assert.equal(JSON.stringify(splitRequests).includes("190"), false);
  assert.equal(JSON.stringify(splitRequests).includes("50%"), false);
});
