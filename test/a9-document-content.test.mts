import assert from "node:assert/strict";
import test from "node:test";
import {
  assertA9ContentMatchesConfirmation,
  extractA9DocsText,
  extractA9PdfText,
  parseA9StructuredInvoiceContent,
} from "@/lib/platform/invoices/a9-document-content";
import { sha256PdfBytes } from "@/lib/platform/invoices/native-v4-exported-pdf";
import { defaultNativeV4Modules, renderNativeV4InvoicePdf } from "@/lib/platform/invoices/native-v4-pdf";

const GENERAL_DOC = [
  "Emoro Building Pty Ltd",
  "TEST_INV_A9A",
  "Subtotal (excl. GST): 123.45",
  "GST (10%): 12.35",
  "Total (incl. GST): 135.80",
].join("\n");

const CONFIRMATION = {
  business: "emoro" as const,
  kind: "general" as const,
  invoiceNumber: "TEST_INV_A9A",
  amountExGstCents: 12345,
  amountIncGstCents: 13580,
};

test("Doc and PDF structured fields are verified separately", () => {
  const matched = assertA9ContentMatchesConfirmation({
    documentText: GENERAL_DOC,
    pdfText: GENERAL_DOC,
    ...CONFIRMATION,
  });
  assert.equal(matched.document.invoiceNumber, "TEST_INV_A9A");
  assert.equal(matched.pdf.amountIncGstCents, 13580);
});

test("Doc right and PDF wrong amount is rejected", () => {
  const pdfWrong = GENERAL_DOC.replace("135.80", "999.00");
  assert.throws(() => assertA9ContentMatchesConfirmation({
    documentText: GENERAL_DOC,
    pdfText: pdfWrong,
    ...CONFIRMATION,
  }), /PDF labeled/);
});

test("PDF right and Doc wrong amount is rejected", () => {
  const docWrong = GENERAL_DOC.replace("123.45", "999.00");
  assert.throws(() => assertA9ContentMatchesConfirmation({
    documentText: docWrong,
    pdfText: GENERAL_DOC,
    ...CONFIRMATION,
  }), /Doc labeled/);
});

test("Deposit wrong inc-GST due amount is rejected", () => {
  const deposit = [
    "Emoro Building Pty Ltd",
    "TEST_INV_DEP",
    "Project Total (Excl. GST): 123.45",
    "Deposit (Excl. GST): 37.04",
    "GST (10%): 3.70",
    "Deposit (Incl. GST): 40.74",
    "Balance (Incl. GST): 95.06",
  ].join("\n");
  const wrong = deposit.replace("Deposit (Incl. GST): 40.74", "Deposit (Incl. GST): 99.99");
  assert.throws(() => assertA9ContentMatchesConfirmation({
    documentText: deposit,
    pdfText: wrong,
    business: "emoro",
    kind: "deposit",
    invoiceNumber: "TEST_INV_DEP",
    amountExGstCents: 12345,
    amountIncGstCents: 13580,
  }), /deposit amount due now/);
});

test("substring false-positive trap is rejected", () => {
  const trap = [
    "Emoro Building Pty Ltd",
    "TEST_INV_A9A",
    "Notes: previous quote mentioned 123.45 and 135.80",
    "Subtotal (excl. GST): 10.00",
    "GST (10%): 1.00",
    "Total (incl. GST): 11.00",
  ].join("\n");
  const parsed = parseA9StructuredInvoiceContent(trap, "general");
  assert.equal(parsed.amountExGstCents, 1000);
  assert.throws(() => assertA9ContentMatchesConfirmation({
    documentText: trap,
    pdfText: GENERAL_DOC,
    ...CONFIRMATION,
  }), /Doc labeled/);
});

const ZWSP = "\u200b";

const DESIGN_A_GENERAL = [
  `ABN: 36 695 596 019 | 0489 181 188 | info.emoro@orosvc.com`,
  "SYNTH-EMB-GEN-001",
  `${ZWSP}Subtotal`,
  `${ZWSP}$765.00`,
  "GST (10%)",
  "$76.50",
  "AMOUNT DUE",
  "$841.50",
  "Account Name: Emoro Building Pty Ltd",
].join("\n");

const DESIGN_A_GENERAL_EMPORO = [
  "ABN: 63 695 532 944 | 0489 181 188 | info.emporo@orosvc.com",
  "SYNTH-EMP-GEN-001",
  "Subtotal   $765.00",
  "GST (10%)   $76.50",
  "AMOUNT DUE   $841.50",
  "Account Name: Emporo Plumbing Pty Ltd",
].join("\n");

const DESIGN_A_DEPOSIT = [
  "Account Name: Emoro Building Pty Ltd",
  "SYNTH-EMB-DEP-003",
  "Project total (excl. GST)",
  "$10,450.00",
  "Project total (incl. GST)",
  "$11,495.00",
  "Deposit subtotal (excl. GST)",
  "$3,135.00",
  "GST on deposit (10%)",
  "$313.50",
  "AMOUNT DUE NOW",
  "$3,448.50",
].join("\n");

function stageSchedule(input: {
  businessLine: string;
  invoiceNumber: string;
  depositStatus: string;
  stage1Status: string;
  stage2Status: string;
  amounts: { projectEx: string; projectGst: string; projectInc: string; stageEx: string; stageGst: string; stageInc: string; finalEx: string; finalGst: string; finalInc: string };
  dueNow: string;
}): string {
  return [
    input.businessLine,
    input.invoiceNumber,
    "STAGE / MILESTONE",
    "%",
    "EXCL. GST",
    "GST (10%)",
    "INCL. GST",
    "STATUS",
    "Deposit — On acceptance, before commencement",
    "30%",
    input.amounts.stageEx,
    input.amounts.stageGst,
    input.amounts.stageInc,
    input.depositStatus,
    "Stage 1 — Rough-in (on completion of waterproofing)",
    "30%",
    input.amounts.stageEx,
    input.amounts.stageGst,
    input.amounts.stageInc,
    input.stage1Status,
    "Stage 2 — Fit-off (on completion of tiling & fit-off)",
    "30%",
    input.amounts.stageEx,
    input.amounts.stageGst,
    input.amounts.stageInc,
    input.stage2Status,
    "Final — On practical completion",
    "10%",
    input.amounts.finalEx,
    input.amounts.finalGst,
    input.amounts.finalInc,
    "Pending",
    "TOTAL",
    "100%",
    input.amounts.projectEx,
    input.amounts.projectGst,
    input.amounts.projectInc,
    "AMOUNT DUE THIS STAGE",
    input.dueNow,
  ].join("\n");
}

const EMORO_STAGE_AMOUNTS = {
  projectEx: "$10,450.00",
  projectGst: "$1,045.00",
  projectInc: "$11,495.00",
  stageEx: "$3,135.00",
  stageGst: "$313.50",
  stageInc: "$3,448.50",
  finalEx: "$1,045.00",
  finalGst: "$104.50",
  finalInc: "$1,149.50",
};

const EMPORO_STAGE_AMOUNTS = {
  projectEx: "$8,200.00",
  projectGst: "$820.00",
  projectInc: "$9,020.00",
  stageEx: "$2,460.00",
  stageGst: "$246.00",
  stageInc: "$2,706.00",
  finalEx: "$820.00",
  finalGst: "$82.00",
  finalInc: "$902.00",
};

const DESIGN_A_STAGE1 = stageSchedule({
  businessLine: "Account Name: Emoro Building Pty Ltd",
  invoiceNumber: "SYNTH-EMB-ST1-004",
  depositStatus: "Paid",
  stage1Status: "Due Now",
  stage2Status: "Pending",
  amounts: EMORO_STAGE_AMOUNTS,
  dueNow: "$3,448.50",
});

const DESIGN_A_FINAL = [
  "Account Name: Emoro Building Pty Ltd",
  "SYNTH-EMB-FIN-002",
  "Subtotal (excl. GST)",
  "$10,450.00",
  "Less: Previous claims paid (excl. GST)",
  "-$9,405.00",
  "Balance due (excl. GST)",
  "$1,045.00",
  "GST on balance (10%)",
  "$104.50",
  "AMOUNT DUE NOW",
  "$1,149.50",
].join("\n");

test("Design A general Doc and PDF parse Account Name, ZWSP, and next-line AMOUNT DUE", () => {
  const matched = assertA9ContentMatchesConfirmation({
    documentText: DESIGN_A_GENERAL,
    pdfText: DESIGN_A_GENERAL.replace(/\n/g, "\n"),
    business: "emoro",
    kind: "general",
    invoiceNumber: "SYNTH-EMB-GEN-001",
    amountExGstCents: 76500,
    amountIncGstCents: 84150,
  });
  assert.equal(matched.document.business, "emoro");
  assert.equal(matched.pdf.payableIncGstCents, 84150);
  const emporo = parseA9StructuredInvoiceContent(DESIGN_A_GENERAL_EMPORO, "general");
  assert.equal(emporo.business, "emporo");
  assert.equal(emporo.amountIncGstCents, 84150);
});

test("Design A deposit requires AMOUNT DUE NOW on the following line", () => {
  const matched = assertA9ContentMatchesConfirmation({
    documentText: DESIGN_A_DEPOSIT,
    pdfText: DESIGN_A_DEPOSIT,
    business: "emoro",
    kind: "deposit",
    invoiceNumber: "SYNTH-EMB-DEP-003",
    amountExGstCents: 1045000,
    amountIncGstCents: 1149500,
  });
  assert.equal(matched.document.payableIncGstCents, 344850);
  assert.equal(matched.pdf.gstCents, 31350);
});

test("Design A stage and final next-line payable fields parse", () => {
  const stage = parseA9StructuredInvoiceContent(DESIGN_A_STAGE1, "stage1");
  assert.equal(stage.business, "emoro");
  assert.equal(stage.payableIncGstCents, 344850);
  assert.equal(stage.gstCents, 31350);
  assert.equal(stage.amountIncGstCents, 1149500);
  const stage2 = parseA9StructuredInvoiceContent(stageSchedule({
    businessLine: "Account Name: Emoro Building Pty Ltd",
    invoiceNumber: "SYNTH-EMB-ST2-005",
    depositStatus: "Paid",
    stage1Status: "Paid",
    stage2Status: "Due Now",
    amounts: EMORO_STAGE_AMOUNTS,
    dueNow: "$3,448.50",
  }), "stage2");
  assert.equal(stage2.payableIncGstCents, 344850);
  const finalInvoice = parseA9StructuredInvoiceContent(DESIGN_A_FINAL, "final");
  assert.equal(finalInvoice.payableIncGstCents, 114950);
  assert.equal(finalInvoice.gstCents, 10450);
  assert.equal(finalInvoice.amountExGstCents, 1045000);
});

function wrappedStageSchedule(input: {
  businessLine: string;
  invoiceNumber: string;
  depositStatus: string;
  stage1Status: string;
  stage2Status: string;
  amounts: { projectEx: string; projectGst: string; projectInc: string; stageEx: string; stageGst: string; stageInc: string; finalEx: string; finalGst: string; finalInc: string };
  dueNow: string;
  wrapAfterNumbers?: boolean;
}): string {
  const depositLead = input.wrapAfterNumbers
    ? `Deposit — On acceptance, before   30%   ${input.amounts.stageEx}   ${input.amounts.stageGst}   ${input.amounts.stageInc}   ${input.depositStatus}`
    : "Deposit — On acceptance, before";
  const stage1Lead = input.wrapAfterNumbers
    ? `Stage 1 — Rough-in (on completion of   30%   ${input.amounts.stageEx}   ${input.amounts.stageGst}   ${input.amounts.stageInc}   ${input.stage1Status}`
    : "Stage 1 — Rough-in (on completion of";
  const stage2Lead = input.wrapAfterNumbers
    ? `Stage 2 — Fit-off (on completion of tiling &   30%   ${input.amounts.stageEx}   ${input.amounts.stageGst}   ${input.amounts.stageInc}   ${input.stage2Status}`
    : "Stage 2 — Fit-off (on completion of tiling &";
  return [
    input.businessLine,
    input.invoiceNumber,
    "STAGE / MILESTONE",
    "%",
    "EXCL. GST",
    "GST (10%)",
    "INCL. GST",
    "STATUS",
    depositLead,
    input.wrapAfterNumbers ? "commencement)" : "commencement)",
    ...(input.wrapAfterNumbers ? [] : ["30%", input.amounts.stageEx, input.amounts.stageGst, input.amounts.stageInc, input.depositStatus]),
    stage1Lead,
    "waterproofing)",
    ...(input.wrapAfterNumbers ? [] : ["30%", input.amounts.stageEx, input.amounts.stageGst, input.amounts.stageInc, input.stage1Status]),
    stage2Lead,
    "fit-off)",
    ...(input.wrapAfterNumbers ? [] : ["30%", input.amounts.stageEx, input.amounts.stageGst, input.amounts.stageInc, input.stage2Status]),
    "Final — On practical completion",
    "10%",
    input.amounts.finalEx,
    input.amounts.finalGst,
    input.amounts.finalInc,
    "Pending",
    "TOTAL",
    "100%",
    input.amounts.projectEx,
    input.amounts.projectGst,
    input.amounts.projectInc,
    "AMOUNT DUE THIS STAGE",
    input.dueNow,
  ].join("\n");
}

test("Design A Stage 1 and Stage 2 parse multi-line wrapped schedule descriptions", () => {
  const cases = [
    {
      business: "emoro" as const,
      kind: "stage1" as const,
      invoiceNumber: "SYNTH-EMB-ST1-004",
      amountExGstCents: 1045000,
      amountIncGstCents: 1149500,
      text: wrappedStageSchedule({
        businessLine: "Account Name: Emoro Building Pty Ltd",
        invoiceNumber: "SYNTH-EMB-ST1-004",
        depositStatus: "Paid",
        stage1Status: "Due Now",
        stage2Status: "Pending",
        amounts: EMORO_STAGE_AMOUNTS,
        dueNow: "$3,448.50",
      }),
      payable: 344850,
    },
    {
      business: "emoro" as const,
      kind: "stage2" as const,
      invoiceNumber: "SYNTH-EMB-ST2-005",
      amountExGstCents: 1045000,
      amountIncGstCents: 1149500,
      text: wrappedStageSchedule({
        businessLine: "Account Name: Emoro Building Pty Ltd",
        invoiceNumber: "SYNTH-EMB-ST2-005",
        depositStatus: "Paid",
        stage1Status: "Paid",
        stage2Status: "Due Now",
        amounts: EMORO_STAGE_AMOUNTS,
        dueNow: "$3,448.50",
        wrapAfterNumbers: true,
      }),
      payable: 344850,
    },
    {
      business: "emporo" as const,
      kind: "stage1" as const,
      invoiceNumber: "SYNTH-EMP-ST1-004",
      amountExGstCents: 820000,
      amountIncGstCents: 902000,
      text: wrappedStageSchedule({
        businessLine: "Account Name: Emporo Plumbing Pty Ltd",
        invoiceNumber: "SYNTH-EMP-ST1-004",
        depositStatus: "Paid",
        stage1Status: "Due Now",
        stage2Status: "Pending",
        amounts: EMPORO_STAGE_AMOUNTS,
        dueNow: "$2,706.00",
        wrapAfterNumbers: true,
      }),
      payable: 270600,
    },
    {
      business: "emporo" as const,
      kind: "stage2" as const,
      invoiceNumber: "SYNTH-EMP-ST2-005",
      amountExGstCents: 820000,
      amountIncGstCents: 902000,
      text: wrappedStageSchedule({
        businessLine: "Account Name: Emporo Plumbing Pty Ltd",
        invoiceNumber: "SYNTH-EMP-ST2-005",
        depositStatus: "Paid",
        stage1Status: "Paid",
        stage2Status: "Due Now",
        amounts: EMPORO_STAGE_AMOUNTS,
        dueNow: "$2,706.00",
      }),
      payable: 270600,
    },
  ];
  for (const item of cases) {
    assert.match(item.text, /Stage 1 — Rough-in \(on completion of\nwaterproofing\)|Stage 1 — Rough-in \(on completion of {3}30%/);
    assert.match(item.text, /Deposit — On acceptance, before\ncommencement\)|Deposit — On acceptance, before {3}30%/);
    const matched = assertA9ContentMatchesConfirmation({
      documentText: item.text,
      pdfText: item.text,
      business: item.business,
      kind: item.kind,
      invoiceNumber: item.invoiceNumber,
      amountExGstCents: item.amountExGstCents,
      amountIncGstCents: item.amountIncGstCents,
    });
    assert.equal(matched.document.payableIncGstCents, item.payable);
    assert.equal(matched.pdf.payableIncGstCents, item.payable);
  }
});

function fullPageStageInvoice(input: {
  business: "emoro" | "emporo";
  kind: "stage1" | "stage2";
  invoiceNumber: string;
  amounts: typeof EMORO_STAGE_AMOUNTS;
  dueNow: string;
  wrapped: boolean;
}): string {
  const legalName = input.business === "emoro" ? "Emoro Building Pty Ltd" : "Emporo Plumbing Pty Ltd";
  const title = input.kind === "stage1" ? "STAGE 1 TAX INVOICE" : "STAGE 2 TAX INVOICE";
  const depositStatus = "Paid";
  const stage1Status = input.kind === "stage1" ? "Due Now" : "Paid";
  const stage2Status = input.kind === "stage2" ? "Due Now" : "Pending";
  const schedule = input.wrapped
    ? wrappedStageSchedule({
      businessLine: `Account Name: ${legalName}`,
      invoiceNumber: input.invoiceNumber,
      depositStatus,
      stage1Status,
      stage2Status,
      amounts: input.amounts,
      dueNow: input.dueNow,
      wrapAfterNumbers: input.kind === "stage2",
    })
    : stageSchedule({
      businessLine: `Account Name: ${legalName}`,
      invoiceNumber: input.invoiceNumber,
      depositStatus,
      stage1Status,
      stage2Status,
      amounts: input.amounts,
      dueNow: input.dueNow,
    });
  const tableStart = schedule.indexOf("STAGE / MILESTONE");
  return [
    title,
    `Account Name: ${legalName}`,
    input.invoiceNumber,
    "Project scope",
    "Stage 1 rough-in follows waterproofing. Stage 2 fit-off follows tiling. Deposit is collected on acceptance. Final is due on practical completion.",
    "Stage 1",
    "Deposit",
    "Final",
    schedule.slice(tableStart),
    "Payment terms",
    "7 days from invoice date",
  ].join("\n");
}

test("Design A Stage 1 and Stage 2 full-page titles and Project scope do not match as schedule rows", () => {
  const cases = [
    {
      business: "emoro" as const,
      kind: "stage1" as const,
      invoiceNumber: "SYNTH-EMB-ST1-004",
      amountExGstCents: 1045000,
      amountIncGstCents: 1149500,
      amounts: EMORO_STAGE_AMOUNTS,
      dueNow: "$3,448.50",
      payable: 344850,
      wrapped: false,
    },
    {
      business: "emoro" as const,
      kind: "stage2" as const,
      invoiceNumber: "SYNTH-EMB-ST2-005",
      amountExGstCents: 1045000,
      amountIncGstCents: 1149500,
      amounts: EMORO_STAGE_AMOUNTS,
      dueNow: "$3,448.50",
      payable: 344850,
      wrapped: true,
    },
    {
      business: "emporo" as const,
      kind: "stage1" as const,
      invoiceNumber: "SYNTH-EMP-ST1-004",
      amountExGstCents: 820000,
      amountIncGstCents: 902000,
      amounts: EMPORO_STAGE_AMOUNTS,
      dueNow: "$2,706.00",
      payable: 270600,
      wrapped: true,
    },
    {
      business: "emporo" as const,
      kind: "stage2" as const,
      invoiceNumber: "SYNTH-EMP-ST2-005",
      amountExGstCents: 820000,
      amountIncGstCents: 902000,
      amounts: EMPORO_STAGE_AMOUNTS,
      dueNow: "$2,706.00",
      payable: 270600,
      wrapped: false,
    },
  ];
  for (const item of cases) {
    const text = fullPageStageInvoice(item);
    assert.match(text, item.kind === "stage1" ? /^STAGE 1 TAX INVOICE/m : /^STAGE 2 TAX INVOICE/m);
    assert.match(text, /Project scope\nStage 1 rough-in follows waterproofing/);
    assert.equal(text.indexOf("STAGE 1 TAX INVOICE") < text.indexOf("STAGE / MILESTONE") || text.indexOf("STAGE 2 TAX INVOICE") < text.indexOf("STAGE / MILESTONE"), true);
    assert.equal(text.indexOf("Project scope") < text.indexOf("STAGE / MILESTONE"), true);
    const matched = assertA9ContentMatchesConfirmation({
      documentText: text,
      pdfText: text,
      business: item.business,
      kind: item.kind,
      invoiceNumber: item.invoiceNumber,
      amountExGstCents: item.amountExGstCents,
      amountIncGstCents: item.amountIncGstCents,
    });
    assert.equal(matched.document.payableIncGstCents, item.payable);
    assert.equal(matched.pdf.payableIncGstCents, item.payable);
  }
});

test("Design A Stage schedule fails closed when the table header is missing or duplicated", () => {
  const fullPage = fullPageStageInvoice({
    business: "emoro",
    kind: "stage1",
    invoiceNumber: "SYNTH-EMB-ST1-004",
    amounts: EMORO_STAGE_AMOUNTS,
    dueNow: "$3,448.50",
    wrapped: false,
  });
  assert.throws(() => parseA9StructuredInvoiceContent(
    fullPage.replace("STAGE / MILESTONE\n%\nEXCL. GST\nGST (10%)\nINCL. GST\nSTATUS\n", ""),
    "stage1",
  ), /table header is missing/);
  assert.throws(() => parseA9StructuredInvoiceContent(
    fullPage.replace("STATUS\nDeposit", "STATUS\nSTAGE / MILESTONE\n%\nEXCL. GST\nGST (10%)\nINCL. GST\nSTATUS\nDeposit"),
    "stage1",
  ), /table header is duplicated/);
  assert.throws(() => parseA9StructuredInvoiceContent(
    fullPage.replace("INCL. GST\nSTATUS", "INCL. GST"),
    "stage1",
  ), /table header is missing/);
});

test("Design A Final, Stage 1, and Stage 2 parse for Emoro and Emporo", () => {
  const cases = [
    {
      business: "emoro" as const,
      kind: "final" as const,
      invoiceNumber: "SYNTH-EMB-FIN-002",
      amountExGstCents: 1045000,
      amountIncGstCents: 1149500,
      text: DESIGN_A_FINAL,
      payable: 114950,
      gst: 10450,
    },
    {
      business: "emporo" as const,
      kind: "final" as const,
      invoiceNumber: "SYNTH-EMP-FIN-002",
      amountExGstCents: 820000,
      amountIncGstCents: 902000,
      text: [
        "Account Name: Emporo Plumbing Pty Ltd",
        "SYNTH-EMP-FIN-002",
        "Subtotal (excl. GST)",
        "$8,200.00",
        "Less: Previous claims paid (excl. GST)",
        "-$7,380.00",
        "Balance due (excl. GST)",
        "$820.00",
        "GST on balance (10%)",
        "$82.00",
        "AMOUNT DUE NOW",
        "$902.00",
      ].join("\n"),
      payable: 90200,
      gst: 8200,
    },
    {
      business: "emoro" as const,
      kind: "stage1" as const,
      invoiceNumber: "SYNTH-EMB-ST1-004",
      amountExGstCents: 1045000,
      amountIncGstCents: 1149500,
      text: DESIGN_A_STAGE1,
      payable: 344850,
      gst: 31350,
    },
    {
      business: "emporo" as const,
      kind: "stage1" as const,
      invoiceNumber: "SYNTH-EMP-ST1-004",
      amountExGstCents: 820000,
      amountIncGstCents: 902000,
      text: stageSchedule({
        businessLine: "Account Name: Emporo Plumbing Pty Ltd",
        invoiceNumber: "SYNTH-EMP-ST1-004",
        depositStatus: "Paid",
        stage1Status: "Due Now",
        stage2Status: "Pending",
        amounts: EMPORO_STAGE_AMOUNTS,
        dueNow: "$2,706.00",
      }),
      payable: 270600,
      gst: 24600,
    },
    {
      business: "emoro" as const,
      kind: "stage2" as const,
      invoiceNumber: "SYNTH-EMB-ST2-005",
      amountExGstCents: 1045000,
      amountIncGstCents: 1149500,
      text: stageSchedule({
        businessLine: "Account Name: Emoro Building Pty Ltd",
        invoiceNumber: "SYNTH-EMB-ST2-005",
        depositStatus: "Paid",
        stage1Status: "Paid",
        stage2Status: "Due Now",
        amounts: EMORO_STAGE_AMOUNTS,
        dueNow: "$3,448.50",
      }),
      payable: 344850,
      gst: 31350,
    },
    {
      business: "emporo" as const,
      kind: "stage2" as const,
      invoiceNumber: "SYNTH-EMP-ST2-005",
      amountExGstCents: 820000,
      amountIncGstCents: 902000,
      text: stageSchedule({
        businessLine: "Account Name: Emporo Plumbing Pty Ltd",
        invoiceNumber: "SYNTH-EMP-ST2-005",
        depositStatus: "Paid",
        stage1Status: "Paid",
        stage2Status: "Due Now",
        amounts: EMPORO_STAGE_AMOUNTS,
        dueNow: "$2,706.00",
      }),
      payable: 270600,
      gst: 24600,
    },
  ];
  for (const item of cases) {
    const matched = assertA9ContentMatchesConfirmation({
      documentText: item.text,
      pdfText: item.text,
      business: item.business,
      kind: item.kind,
      invoiceNumber: item.invoiceNumber,
      amountExGstCents: item.amountExGstCents,
      amountIncGstCents: item.amountIncGstCents,
    });
    assert.equal(matched.document.payableIncGstCents, item.payable);
    assert.equal(matched.pdf.gstCents, item.gst);
  }
});

test("Design A Final and Stage negatives fail closed", () => {
  assert.throws(() => assertA9ContentMatchesConfirmation({
    documentText: DESIGN_A_FINAL.replace("$104.50", "$1,045.00"),
    pdfText: DESIGN_A_FINAL,
    business: "emoro",
    kind: "final",
    invoiceNumber: "SYNTH-EMB-FIN-002",
    amountExGstCents: 1045000,
    amountIncGstCents: 1149500,
  }), /GST on balance|Final amount due now|Doc labeled|Final invoice/);
  assert.throws(() => parseA9StructuredInvoiceContent(
    DESIGN_A_FINAL.replace("-$9,405.00", "-$3,135.00"),
    "final",
  ), /previous claims|balance due/);
  assert.throws(() => parseA9StructuredInvoiceContent(
    DESIGN_A_STAGE1.replace("Due Now", "Pending"),
    "stage1",
  ), /status does not match|payable fields are missing|Stage schedule/);
  assert.throws(() => assertA9ContentMatchesConfirmation({
    documentText: DESIGN_A_STAGE1,
    pdfText: DESIGN_A_STAGE1.replace("$313.50\n$3,448.50\nDue Now", "$1,045.00\n$3,448.50\nDue Now"),
    business: "emoro",
    kind: "stage1",
    invoiceNumber: "SYNTH-EMB-ST1-004",
    amountExGstCents: 1045000,
    amountIncGstCents: 1149500,
  }), /PDF labeled|stage amount due|GST/);
  assert.throws(() => parseA9StructuredInvoiceContent(
    `${DESIGN_A_FINAL}\nGST on balance (10%)\n$999.00`,
    "final",
  ), /Duplicate conflicting/);
  assert.throws(() => assertA9ContentMatchesConfirmation({
    documentText: DESIGN_A_FINAL.replace("Emoro Building Pty Ltd", "Emporo Plumbing Pty Ltd"),
    pdfText: DESIGN_A_FINAL,
    business: "emoro",
    kind: "final",
    invoiceNumber: "SYNTH-EMB-FIN-002",
    amountExGstCents: 1045000,
    amountIncGstCents: 1149500,
  }), /Doc business/);
});

test("Design A wrong amount on Doc or PDF still fails closed", () => {
  assert.throws(() => assertA9ContentMatchesConfirmation({
    documentText: DESIGN_A_GENERAL,
    pdfText: DESIGN_A_GENERAL.replace("$841.50", "$999.00"),
    business: "emoro",
    kind: "general",
    invoiceNumber: "SYNTH-EMB-GEN-001",
    amountExGstCents: 76500,
    amountIncGstCents: 84150,
  }), /PDF labeled/);
  assert.throws(() => assertA9ContentMatchesConfirmation({
    documentText: DESIGN_A_DEPOSIT.replace("$3,448.50", "$1.00"),
    pdfText: DESIGN_A_DEPOSIT,
    business: "emoro",
    kind: "deposit",
    invoiceNumber: "SYNTH-EMB-DEP-003",
    amountExGstCents: 1045000,
    amountIncGstCents: 1149500,
  }), /Doc deposit amount due now|Doc labeled/);
});

function nativeParagraph(text: string) {
  return { paragraph: { elements: [{ textRun: { content: text.endsWith("\n") ? text : `${text}\n` } }] } };
}

function nativeTable(rows: string[][]) {
  return {
    table: {
      tableRows: rows.map((cells) => ({
        tableCells: cells.map((cell) => ({ content: [nativeParagraph(cell)] })),
      })),
    },
  };
}

function nativeStageDocsJson(input: {
  business: "emoro" | "emporo";
  kind: "stage1" | "stage2";
  invoiceNumber: string;
  duplicateHeader?: boolean;
}) {
  const legalName = input.business === "emoro" ? "Emoro Building Pty Ltd" : "Emporo Plumbing Pty Ltd";
  const title = input.kind === "stage1" ? "STAGE 1 TAX INVOICE" : "STAGE 2 TAX INVOICE";
  const amounts = input.business === "emoro"
    ? { projectEx: "$10,450.00", projectGst: "$1,045.00", projectInc: "$11,495.00", stageEx: "$3,135.00", stageGst: "$313.50", stageInc: "$3,448.50", finalEx: "$1,045.00", finalGst: "$104.50", finalInc: "$1,149.50", dueNow: "$3,448.50" }
    : { projectEx: "$8,200.00", projectGst: "$820.00", projectInc: "$9,020.00", stageEx: "$2,460.00", stageGst: "$246.00", stageInc: "$2,706.00", finalEx: "$820.00", finalGst: "$82.00", finalInc: "$902.00", dueNow: "$2,706.00" };
  const stage1Status = input.kind === "stage1" ? "Due Now" : "Paid";
  const stage2Status = input.kind === "stage2" ? "Due Now" : "Pending";
  const header = ["STAGE / MILESTONE", "%", "EXCL. GST", "GST (10%)", "INCL. GST", "STATUS"];
  const scheduleRows = [
    header,
    ["Deposit - On acceptance, before commencement", "30%", amounts.stageEx, amounts.stageGst, amounts.stageInc, "Paid"],
    ["Stage 1 - Rough-in (on completion of waterproofing)", "30%", amounts.stageEx, amounts.stageGst, amounts.stageInc, stage1Status],
    ["Stage 2 - Fit-off (on completion of tiling and fit-off)", "30%", amounts.stageEx, amounts.stageGst, amounts.stageInc, stage2Status],
    ["Final - On practical completion", "10%", amounts.finalEx, amounts.finalGst, amounts.finalInc, "Pending"],
    ["TOTAL", "100%", amounts.projectEx, amounts.projectGst, amounts.projectInc, ""],
  ];
  return {
    body: {
      content: [
        nativeParagraph(title),
        nativeParagraph(`Account Name: ${legalName}`),
        nativeParagraph(input.invoiceNumber),
        nativeParagraph("Project scope"),
        nativeParagraph("Stage 1 rough-in follows waterproofing. Stage 2 fit-off follows tiling. Deposit is collected on acceptance. Final is due on practical completion."),
        nativeTable(scheduleRows),
        ...(input.duplicateHeader ? [nativeTable(scheduleRows)] : []),
        nativeParagraph("AMOUNT DUE THIS STAGE"),
        nativeParagraph(amounts.dueNow),
        nativeParagraph("Payment terms"),
        nativeParagraph("7 days from invoice date"),
      ],
    },
  };
}

test("extractA9DocsText collects each native Google Docs text run once", () => {
  const extracted = extractA9DocsText({
    body: {
      content: [
        nativeParagraph("STAGE 1 TAX INVOICE"),
        nativeTable([["STAGE / MILESTONE", "STATUS"], ["Deposit", "Paid"]]),
      ],
    },
  });
  assert.equal(extracted.includes("STAGE 1 TAX INVOICE"), true);
  assert.equal(extracted.split("STAGE 1 TAX INVOICE").length - 1, 1);
  assert.equal(extracted.split("STAGE / MILESTONE").length - 1, 1);
  assert.match(extracted, /STAGE 1 TAX INVOICE\nSTAGE \/ MILESTONE\nSTATUS\nDeposit\nPaid/);
});

test("native Google Docs JSON Stage 1 and Stage 2 extract each text run once for Emoro and Emporo", () => {
  const cases = [
    { business: "emoro" as const, kind: "stage1" as const, invoiceNumber: "SYNTH-EMB-ST1-004", amountExGstCents: 1045000, amountIncGstCents: 1149500, payable: 344850 },
    { business: "emoro" as const, kind: "stage2" as const, invoiceNumber: "SYNTH-EMB-ST2-005", amountExGstCents: 1045000, amountIncGstCents: 1149500, payable: 344850 },
    { business: "emporo" as const, kind: "stage1" as const, invoiceNumber: "SYNTH-EMP-ST1-004", amountExGstCents: 820000, amountIncGstCents: 902000, payable: 270600 },
    { business: "emporo" as const, kind: "stage2" as const, invoiceNumber: "SYNTH-EMP-ST2-005", amountExGstCents: 820000, amountIncGstCents: 902000, payable: 270600 },
  ];
  for (const item of cases) {
    const document = nativeStageDocsJson(item);
    const extracted = extractA9DocsText(document);
    const title = item.kind === "stage1" ? "STAGE 1 TAX INVOICE" : "STAGE 2 TAX INVOICE";
    assert.equal(extracted.split(title).length - 1, 1);
    assert.equal(extracted.split("STAGE / MILESTONE").length - 1, 1);
    assert.equal(extracted.split(item.invoiceNumber).length - 1, 1);
    const parsed = parseA9StructuredInvoiceContent(extracted, item.kind);
    assert.equal(parsed.business, item.business);
    assert.equal(parsed.payableIncGstCents, item.payable);
    assert.throws(() => parseA9StructuredInvoiceContent(
      extractA9DocsText(nativeStageDocsJson({ ...item, duplicateHeader: true })),
      item.kind,
    ), /table header is duplicated/);
  }
});

test("Google Docs Shift+Enter vertical tabs split Payment details identity lines", () => {
  const softBreakDoc = [
    "SYNTH-EMB-GEN-001",
    "Subtotal",
    "$765.00",
    "GST (10%)",
    "$76.50",
    "AMOUNT DUE",
    "$841.50",
    "Account Name: Emoro Building Pty Ltd\u000bReference: SYNTH-EMB-GEN-001",
  ].join("\n");
  const extracted = extractA9DocsText({
    body: {
      content: [{
        paragraph: {
          elements: [{ textRun: { content: softBreakDoc } }],
        },
      }],
    },
  });
  assert.equal(extracted.includes("\u000b"), false);
  assert.match(extracted, /Account Name: Emoro Building Pty Ltd\nReference: SYNTH-EMB-GEN-001/);
  const parsed = parseA9StructuredInvoiceContent(softBreakDoc, "general");
  assert.equal(parsed.business, "emoro");
  assert.equal(parsed.invoiceNumber, "SYNTH-EMB-GEN-001");
  assert.equal(parsed.amountIncGstCents, 84150);
  assert.throws(() => parseA9StructuredInvoiceContent(
    softBreakDoc.replace("Emoro Building Pty Ltd", "Wrong Brand Pty Ltd"),
    "general",
  ), /business identity/);
});

test("cross-brand Account Name is rejected", () => {
  assert.throws(() => parseA9StructuredInvoiceContent(
    `${DESIGN_A_GENERAL}\nAccount Name: Emporo Plumbing Pty Ltd`,
    "general",
  ), /business identity/);
  assert.throws(() => assertA9ContentMatchesConfirmation({
    documentText: DESIGN_A_GENERAL.replace("Account Name: Emoro Building Pty Ltd", "Account Name: Emporo Plumbing Pty Ltd"),
    pdfText: DESIGN_A_GENERAL,
    business: "emoro",
    kind: "general",
    invoiceNumber: "SYNTH-EMB-GEN-001",
    amountExGstCents: 76500,
    amountIncGstCents: 84150,
  }), /Doc business/);
});

test("extractA9PdfText leaves the caller PDF buffer intact", async () => {
  const rendered = await renderNativeV4InvoicePdf({
    business: "emoro",
    kind: "general",
    customerName: "Synthetic Customer",
    address: "1 Test Street",
    invoiceNumber: "TEST_INV_A9A",
    issueDate: "2026-12-27",
    amountExGst: "123.45",
    workCompleted: "Synthetic isolated test work.",
    recommendation: "Monitor the synthetic fixture.",
    notes: "Synthetic notes only.",
    modules: defaultNativeV4Modules(),
    dueDays: 14,
  });
  const pdfBytes = rendered.taxInvoicePdf;
  const originalLength = pdfBytes.byteLength;
  const originalSha256 = sha256PdfBytes(pdfBytes);
  assert.equal(originalLength > 0, true);
  const text = await extractA9PdfText(pdfBytes);
  assert.equal(text.length > 0, true);
  assert.equal(pdfBytes.byteLength, originalLength);
  assert.equal(sha256PdfBytes(pdfBytes), originalSha256);
});
