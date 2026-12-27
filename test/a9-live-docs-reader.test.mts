import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { invoiceTemplates } from "@/lib/platform/billing/invoice-copy";
import {
  A9_ISOLATED_FOLDER_ID,
  A9_V4_COPY_MAPPING,
  a9MappedCopyIds,
  lookupA9TrustedCopyByDocId,
  resolveA9TrustedCopy,
} from "@/lib/platform/invoices/a9-v4-copy-registry";
import {
  A9_NATIVE_DOC_MIME,
  assertA9LiveIsolation,
  createA9ReadOnlyDocsAdapter,
  type A9DriveFetch,
} from "@/lib/platform/invoices/a9-live-docs-reader";
import { exportA9RevisionBoundPdf } from "@/lib/platform/invoices/a9-revision-bound-export";
import { extractA9DocsText, extractA9PdfText } from "@/lib/platform/invoices/a9-document-content";
import { sha256PdfBytes } from "@/lib/platform/invoices/native-v4-exported-pdf";
import { defaultNativeV4Modules, renderNativeV4InvoicePdf } from "@/lib/platform/invoices/native-v4-pdf";
import { nativeV4PaymentLines } from "@/lib/platform/invoices/native-v4-schedule";
import { A9_COMPANION_SOURCES } from "@/lib/platform/invoices/a9-companion-source";
import {
  FENCE_TEMPLATE_ID,
  ORIGINAL_INVOICE_TEMPLATE_IDS,
  PROTECTED_FOLDER_IDS,
} from "@/lib/platform/invoices/native-v4-ids";
import type { InvoiceBusiness, InvoiceKind } from "@/lib/platform/invoices/tokens";

const TOKEN = "a9-test-drive-token";
const INVOICE = "TEST_INV_A9A";

type DriveFile = {
  id: string;
  parents: string[];
  shared: boolean;
  revisionId: string;
  version: string;
  modifiedTime: string;
  mimeType: string;
  pdf: Uint8Array;
  documentText: string;
  documentJson?: unknown;
  includeHeadRevisionId?: boolean;
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function pdfResponse(bytes: Uint8Array): Response {
  return new Response(Buffer.from(bytes), { status: 200, headers: { "content-type": "application/pdf" } });
}

async function renderPair(business: InvoiceBusiness, kind: InvoiceKind, invoiceNumber = INVOICE) {
  return renderNativeV4InvoicePdf({
    business,
    kind,
    customerName: "Synthetic Customer",
    address: "1 Test Street",
    invoiceNumber,
    issueDate: "2026-12-27",
    amountExGst: "123.45",
    workCompleted: "Synthetic isolated test work.",
    recommendation: "Monitor the synthetic fixture.",
    notes: "Synthetic notes only.",
    modules: defaultNativeV4Modules(),
    dueDays: 14,
  });
}

function createMockGoogle(files: Map<string, DriveFile>, companions: Map<string, Uint8Array>, hooks?: {
  onExport?: (file: DriveFile) => void;
  revisionAfterExport?: string;
}) {
  const calls: { method: string; url: string }[] = [];
  const fetchImpl: A9DriveFetch = async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ method, url });
    if (method !== "GET") return new Response("write blocked", { status: 405 });
    const parsed = new URL(url);
    if (parsed.hostname === "docs.googleapis.com") {
      const match = /\/documents\/([^/]+)$/.exec(parsed.pathname);
      const id = decodeURIComponent(match?.[1] ?? "");
      const file = files.get(id);
      if (!file) return new Response("missing", { status: 404 });
      const nativeBody = file.documentJson && typeof file.documentJson === "object"
        ? file.documentJson as Record<string, unknown>
        : {
          body: {
            content: file.documentText.split("\n").map((line) => ({
              paragraph: { elements: [{ textRun: { content: `${line}\n` } }] },
            })),
          },
        };
      return jsonResponse({
        documentId: file.id,
        revisionId: file.revisionId,
        title: "Synthetic isolated copy",
        ...nativeBody,
      });
    }
    const match = /\/files\/([^/]+)(?:\/(export|revisions))?$/.exec(parsed.pathname);
    if (!match) return new Response("missing", { status: 404 });
    const id = decodeURIComponent(match[1]!);
    if (parsed.searchParams.get("alt") === "media") {
      const companion = companions.get(id);
      if (!companion) return new Response("missing", { status: 404 });
      return pdfResponse(companion);
    }
    const file = files.get(id);
    if (!file) return new Response("missing", { status: 404 });
    if (match[2] === "export") {
      hooks?.onExport?.(file);
      if (hooks?.revisionAfterExport) file.revisionId = hooks.revisionAfterExport;
      return pdfResponse(file.pdf);
    }
    const driveBody: Record<string, unknown> = {
      id: file.id,
      parents: file.parents,
      shared: file.shared,
      mimeType: file.mimeType,
      version: file.version,
      modifiedTime: file.modifiedTime,
    };
    if (file.includeHeadRevisionId) driveBody.headRevisionId = file.revisionId;
    return jsonResponse(driveBody);
  };
  return { fetchImpl, calls };
}

function localCompanionsFrom(companions: Map<string, Uint8Array>) {
  const localCompanions: Partial<Record<InvoiceBusiness, Partial<Record<InvoiceKind, Uint8Array>>>> = {
    emoro: {},
    emporo: {},
  };
  for (const business of ["emoro", "emporo"] as const) {
    for (const kind of ["general", "deposit", "stage1", "stage2", "final"] as const) {
      localCompanions[business]![kind] = companions.get(A9_COMPANION_SOURCES[business][kind]);
    }
  }
  return localCompanions;
}

function adapterFor(files: Map<string, DriveFile>, companions: Map<string, Uint8Array>, hooks?: {
  onExport?: (file: DriveFile) => void;
  revisionAfterExport?: string;
}) {
  const drive = createMockGoogle(files, companions, hooks);
  return {
    drive,
    adapter: createA9ReadOnlyDocsAdapter({
      accessToken: TOKEN,
      fetchImpl: drive.fetchImpl,
      localCompanions: localCompanionsFrom(companions),
    }),
  };
}

async function isolatedFile(docId: string, business: InvoiceBusiness, kind: InvoiceKind, revision = "rev-live-1"): Promise<DriveFile> {
  const rendered = await renderPair(business, kind);
  const entity = business === "emoro" ? "Emoro Building Pty Ltd" : "Emporo Plumbing Pty Ltd";
  return {
    id: docId,
    parents: [A9_ISOLATED_FOLDER_ID],
    shared: false,
    revisionId: revision,
    version: "17",
    modifiedTime: "2026-12-27T01:00:00.000Z",
    mimeType: A9_NATIVE_DOC_MIME,
    pdf: rendered.taxInvoicePdf,
    documentText: [entity, INVOICE, ...nativeV4PaymentLines(kind, "123.45")].join("\n"),
    companionPdf: rendered.companionPdf,
  } as DriveFile & { companionPdf: Uint8Array };
}

async function filesForAllCopies(): Promise<{ files: Map<string, DriveFile>; companions: Map<string, Uint8Array> }> {
  const files = new Map<string, DriveFile>();
  const companions = new Map<string, Uint8Array>();
  for (const business of ["emoro", "emporo"] as const) {
    for (const kind of ["general", "deposit", "stage1", "stage2", "final"] as const) {
      const file = await isolatedFile(A9_V4_COPY_MAPPING[business][kind], business, kind);
      files.set(file.id, file);
      companions.set(A9_COMPANION_SOURCES[business][kind], (file as DriveFile & { companionPdf: Uint8Array }).companionPdf);
    }
  }
  return { files, companions };
}

async function confirmationFor(file: DriveFile, companions: Map<string, Uint8Array>, business: InvoiceBusiness, kind: InvoiceKind) {
  return {
    business,
    invoiceNumber: INVOICE,
    amountExGstCents: 12345,
    amountIncGstCents: 13580,
    liveRevisionId: file.revisionId,
    pdfSha256: sha256PdfBytes(file.pdf),
    companionSha256: sha256PdfBytes(companions.get(A9_COMPANION_SOURCES[business][kind])!),
  };
}

test("A9 trusted registry is hard-locked to the 10 isolated copies and resolves by business and kind only", () => {
  assert.equal(a9MappedCopyIds().length, 10);
  assert.equal(new Set(a9MappedCopyIds()).size, 10);
  assert.equal(A9_V4_COPY_MAPPING.emoro.general, "1Ywtc6ELNAibRcUMB55M_4SZOkiIi8zhqQZQ2cE7fQtI");
  assert.equal(A9_V4_COPY_MAPPING.emoro.final, "13B8m-J3QbkdTHZkSzLrbN2-pvWk-j-Vn37pWmsarurI");
  assert.equal(A9_V4_COPY_MAPPING.emoro.deposit, "1cX1TK6_A_2x0QYFHpoonAZSbQb9C7GG3pvND0EJojD4");
  assert.equal(A9_V4_COPY_MAPPING.emoro.stage1, "1m3DztfNM28tE5Pxyo9pG8UQ3ozvsUjWpq7LVuKVOl3s");
  assert.equal(A9_V4_COPY_MAPPING.emoro.stage2, "1zaOVsr346shXrrj0AoiCpe7taDGycnFUboxI4nF3wio");
  assert.equal(A9_V4_COPY_MAPPING.emporo.general, "10AMzCeWsX8dkoxFMI84x2kDOtOsb01_hdS41YRZrj28");
  assert.equal(A9_V4_COPY_MAPPING.emporo.final, "1NZbBV6oyfHYQi6wpohgMWU-b5Ni86LIpDndWkApqYzQ");
  assert.equal(A9_V4_COPY_MAPPING.emporo.deposit, "1kxPc45RTyZPXajD4cqMy34ptuDIv17tcHUNIyoO8UZU");
  assert.equal(A9_V4_COPY_MAPPING.emporo.stage1, "14paFd6tYNJZ95oc3x3wPKGB2Qc9gGZmKmqyo4uFLMj8");
  assert.equal(A9_V4_COPY_MAPPING.emporo.stage2, "15UKGafPEC4t4LaVARQKprJURakie1tKd0vrsEj1-oR0");
  const resolved = resolveA9TrustedCopy({ business: "emoro", kind: "general" });
  assert.equal(resolved.docId, A9_V4_COPY_MAPPING.emoro.general);
  assert.equal(resolved.parentFolderId, A9_ISOLATED_FOLDER_ID);
  assert.equal(ORIGINAL_INVOICE_TEMPLATE_IDS.length, 11);
  assert.equal(PROTECTED_FOLDER_IDS.length, 4);
  for (const id of [...ORIGINAL_INVOICE_TEMPLATE_IDS, FENCE_TEMPLATE_ID, ...PROTECTED_FOLDER_IDS]) {
    assert.equal(lookupA9TrustedCopyByDocId(id), null);
  }
});

test("caller-supplied registry, docId, folder, brand, kind, or revision overrides are rejected", () => {
  assert.throws(() => resolveA9TrustedCopy({ business: "emoro", kind: "general", docId: A9_V4_COPY_MAPPING.emoro.general }), /overrides are rejected/);
  assert.throws(() => resolveA9TrustedCopy({ business: "emoro", kind: "general", parentFolderId: A9_ISOLATED_FOLDER_ID }), /overrides are rejected/);
  assert.throws(() => resolveA9TrustedCopy({ business: "emoro", kind: "general", registry: {} }), /overrides are rejected/);
  assert.throws(() => resolveA9TrustedCopy({ business: "emoro", kind: "general", revisionId: "rev-1" }), /overrides are rejected/);
});

test("native Docs adapter uses documents.get revisionId when Drive files.get omits headRevisionId", async () => {
  const { files, companions } = await filesForAllCopies();
  const drive = createMockGoogle(files, companions);
  const adapter = createA9ReadOnlyDocsAdapter({ accessToken: TOKEN, fetchImpl: drive.fetchImpl });
  const metadata = await adapter.readMetadata({ business: "emporo", kind: "final" });
  assert.equal(metadata.docId, A9_V4_COPY_MAPPING.emporo.final);
  assert.equal(metadata.revisionId, "rev-live-1");
  assert.equal(metadata.version, "17");
  assert.equal(metadata.modifiedTime, "2026-12-27T01:00:00.000Z");
  assert.equal(metadata.mimeType, A9_NATIVE_DOC_MIME);
  assert.equal(metadata.shared, false);
  assert.equal(drive.calls.some((call) => call.url.includes("docs.googleapis.com/v1/documents/")), true);
  assert.equal(drive.calls.some((call) => call.url.includes("headRevisionId")), false);
  const source = readFileSync(new URL("../src/lib/platform/invoices/a9-live-docs-reader.ts", import.meta.url), "utf8");
  assert.equal(source.includes("headRevisionId"), true);
  assert.match(source, /documents\.get|docs\.googleapis\.com/);
  assert.equal(drive.calls.every((call) => call.method === "GET"), true);
});

test("live isolation rejects wrong parent, extra parents, shared copies, and original templates", async () => {
  const general = A9_V4_COPY_MAPPING.emoro.general;
  const wrong = await filesForAllCopies();
  wrong.files.set(general, { ...(await isolatedFile(general, "emoro", "general")), parents: ["1w62Hbo-wA6WLsFhqFHKRZe1AO6DWlAnQ"] });
  await assert.rejects(() => createA9ReadOnlyDocsAdapter({
    accessToken: TOKEN,
    fetchImpl: createMockGoogle(wrong.files, wrong.companions).fetchImpl,
  }).readMetadata({ business: "emoro", kind: "general" }), /parent folder/);

  const extra = await filesForAllCopies();
  extra.files.set(general, { ...(await isolatedFile(general, "emoro", "general")), parents: [A9_ISOLATED_FOLDER_ID, "extra-folder"] });
  await assert.rejects(() => createA9ReadOnlyDocsAdapter({
    accessToken: TOKEN,
    fetchImpl: createMockGoogle(extra.files, extra.companions).fetchImpl,
  }).readMetadata({ business: "emoro", kind: "general" }), /parent folder/);

  const shared = await filesForAllCopies();
  shared.files.set(general, { ...(await isolatedFile(general, "emoro", "general")), shared: true });
  await assert.rejects(() => createA9ReadOnlyDocsAdapter({
    accessToken: TOKEN,
    fetchImpl: createMockGoogle(shared.files, shared.companions).fetchImpl,
  }).readMetadata({ business: "emoro", kind: "general" }), /unshared/);

  assert.throws(() => assertA9LiveIsolation({
    docId: invoiceTemplates.emoro.general,
    parents: [A9_ISOLATED_FOLDER_ID],
    shared: false,
    revisionId: "rev-1",
    mimeType: A9_NATIVE_DOC_MIME,
  }), /Original invoice templates/);
});

test("pre/post export binding uses native Docs revisionId and verifies document content", async () => {
  const { files, companions } = await filesForAllCopies();
  const file = files.get(A9_V4_COPY_MAPPING.emoro.general)!;
  const { drive, adapter } = adapterFor(files, companions);
  const confirmation = await confirmationFor(file, companions, "emoro", "general");
  const originalLength = file.pdf.byteLength;
  const originalSha256 = sha256PdfBytes(file.pdf);
  const bound = await exportA9RevisionBoundPdf({
    adapter,
    business: "emoro",
    kind: "general",
    confirmation,
    expectedRevisionId: "rev-live-1",
    expectedPdfSha256: confirmation.pdfSha256,
  });
  assert.equal(bound.liveRevisionId, "rev-live-1");
  assert.equal(bound.pdfSha256, confirmation.pdfSha256);
  assert.equal(bound.companionSha256, confirmation.companionSha256);
  assert.equal(bound.invoiceNumber, INVOICE);
  assert.equal(bound.amountExGstCents, 12345);
  assert.equal(bound.amountIncGstCents, 13580);
  assert.equal(file.pdf.byteLength, originalLength);
  assert.equal(sha256PdfBytes(file.pdf), originalSha256);
  assert.equal(bound.taxInvoicePdf.byteLength, originalLength);
  assert.equal(sha256PdfBytes(bound.taxInvoicePdf), originalSha256);
  assert.equal(bound.pdfBytes.byteLength, originalLength);
  assert.equal(sha256PdfBytes(bound.pdfBytes), originalSha256);
});

test("revision drift, missing pins, wrong amount, wrong invoice number, and forged SHA fail closed", async () => {
  const first = await filesForAllCopies();
  const file = first.files.get(A9_V4_COPY_MAPPING.emoro.general)!;
  const confirmation = await confirmationFor(file, first.companions, "emoro", "general");
  const drift = adapterFor(first.files, first.companions, { revisionAfterExport: "rev-live-2" });
  await assert.rejects(() => exportA9RevisionBoundPdf({
    adapter: drift.adapter,
    business: "emoro",
    kind: "general",
    confirmation,
  }), /changed between pre-export and post-export/);

  const stable = await filesForAllCopies();
  const adapter = adapterFor(stable.files, stable.companions).adapter;
  const stableFile = stable.files.get(A9_V4_COPY_MAPPING.emoro.general)!;
  const stableConfirmation = await confirmationFor(stableFile, stable.companions, "emoro", "general");
  await assert.rejects(() => exportA9RevisionBoundPdf({
    adapter,
    business: "emoro",
    kind: "general",
    confirmation: { ...stableConfirmation, liveRevisionId: "" },
  }), /Pinned revision is required/);
  await assert.rejects(() => exportA9RevisionBoundPdf({
    adapter,
    business: "emoro",
    kind: "general",
    confirmation: { ...stableConfirmation, pdfSha256: "" },
  }), /Pinned PDF SHA-256 is required/);
  await assert.rejects(() => exportA9RevisionBoundPdf({
    adapter,
    business: "emoro",
    kind: "general",
    confirmation: { ...stableConfirmation, pdfSha256: "0".repeat(64) },
  }), /SHA-256/);
  await assert.rejects(() => exportA9RevisionBoundPdf({
    adapter,
    business: "emoro",
    kind: "general",
    confirmation: { ...stableConfirmation, invoiceNumber: "TEST_INV_WRONG" },
  }), /invoice number/);
  await assert.rejects(() => exportA9RevisionBoundPdf({
    adapter,
    business: "emoro",
    kind: "general",
    confirmation: { ...stableConfirmation, amountExGstCents: 99900, amountIncGstCents: 109890 },
  }), /amount/);
  await assert.rejects(() => exportA9RevisionBoundPdf({
    adapter,
    business: "emoro",
    kind: "general",
    confirmation: stableConfirmation,
    expectedRevisionId: "rev-other",
  }), /Pinned revision/);
});

test("same-source companion PDF is rejected even when bytes or SHA differ", async () => {
  const { files, companions } = await filesForAllCopies();
  const invoiceId = A9_V4_COPY_MAPPING.emoro.general;
  const { adapter, drive } = adapterFor(files, companions);
  await assert.rejects(() => adapter.exportCompanionPdf({
    business: "emoro",
    kind: "general",
    companionSource: invoiceId,
  }), /cannot be the Tax Invoice|independent companion|registered independent/);
  await adapter.exportCompanionPdf({
    business: "emoro",
    kind: "general",
    companionSource: A9_COMPANION_SOURCES.emoro.general,
  });
  assert.equal(drive.calls.some((call) => call.url.includes("a9-companion-")), false);

  const sameBytes = new Map(companions);
  sameBytes.set(A9_COMPANION_SOURCES.emoro.general, files.get(invoiceId)!.pdf);
  const confirmation = await confirmationFor(files.get(invoiceId)!, sameBytes, "emoro", "general");
  await assert.rejects(() => exportA9RevisionBoundPdf({
    adapter: adapterFor(files, sameBytes).adapter,
    business: "emoro",
    kind: "general",
    confirmation: { ...confirmation, companionSha256: confirmation.pdfSha256 },
  }), /distinct|cannot equal/);
});

async function renderTextPdf(text: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const lines = text.split("\n");
  let page = doc.addPage([595.28, 841.89]);
  let y = 800;
  for (const line of lines) {
    if (y < 40) {
      page = doc.addPage([595.28, 841.89]);
      y = 800;
    }
    page.drawText(line.slice(0, 110), { x: 36, y, size: 9, font });
    y -= 12;
  }
  return doc.save();
}

function fullPageStageInvoice(input: {
  business: InvoiceBusiness;
  kind: "stage1" | "stage2";
  invoiceNumber: string;
}): string {
  const legalName = input.business === "emoro" ? "Emoro Building Pty Ltd" : "Emporo Plumbing Pty Ltd";
  const title = input.kind === "stage1" ? "STAGE 1 TAX INVOICE" : "STAGE 2 TAX INVOICE";
  const amounts = input.business === "emoro"
    ? { projectEx: "$10,450.00", projectGst: "$1,045.00", projectInc: "$11,495.00", stageEx: "$3,135.00", stageGst: "$313.50", stageInc: "$3,448.50", finalEx: "$1,045.00", finalGst: "$104.50", finalInc: "$1,149.50", dueNow: "$3,448.50" }
    : { projectEx: "$8,200.00", projectGst: "$820.00", projectInc: "$9,020.00", stageEx: "$2,460.00", stageGst: "$246.00", stageInc: "$2,706.00", finalEx: "$820.00", finalGst: "$82.00", finalInc: "$902.00", dueNow: "$2,706.00" };
  const stage1Status = input.kind === "stage1" ? "Due Now" : "Paid";
  const stage2Status = input.kind === "stage2" ? "Due Now" : "Pending";
  return [
    title,
    `Account Name: ${legalName}`,
    input.invoiceNumber,
    "Project scope",
    "Stage 1 rough-in follows waterproofing. Stage 2 fit-off follows tiling. Deposit is collected on acceptance. Final is due on practical completion.",
    "STAGE / MILESTONE",
    "%",
    "EXCL. GST",
    "GST (10%)",
    "INCL. GST",
    "STATUS",
    "Deposit - On acceptance, before commencement",
    "30%",
    amounts.stageEx,
    amounts.stageGst,
    amounts.stageInc,
    "Paid",
    "Stage 1 - Rough-in (on completion of waterproofing)",
    "30%",
    amounts.stageEx,
    amounts.stageGst,
    amounts.stageInc,
    stage1Status,
    "Stage 2 - Fit-off (on completion of tiling and fit-off)",
    "30%",
    amounts.stageEx,
    amounts.stageGst,
    amounts.stageInc,
    stage2Status,
    "Final - On practical completion",
    "10%",
    amounts.finalEx,
    amounts.finalGst,
    amounts.finalInc,
    "Pending",
    "TOTAL",
    "100%",
    amounts.projectEx,
    amounts.projectGst,
    amounts.projectInc,
    "AMOUNT DUE THIS STAGE",
    amounts.dueNow,
    "Payment terms",
    "7 days from invoice date",
  ].join("\n");
}

function nativeParagraph(text: string) {
  return { paragraph: { elements: [{ textRun: { content: text.endsWith("\n") ? text : `${text}\n` } }] } };
}

function nativeStageDocsJson(documentText: string, duplicateHeader = false) {
  const lines = documentText.split("\n");
  const tableStart = lines.indexOf("STAGE / MILESTONE");
  const dueIndex = lines.indexOf("AMOUNT DUE THIS STAGE");
  const before = lines.slice(0, tableStart).map((line) => nativeParagraph(line));
  const tableLines = lines.slice(tableStart, dueIndex);
  const rows: string[][] = [];
  for (let index = 0; index < tableLines.length;) {
    const width = tableLines[index] === "TOTAL" ? 5 : 6;
    rows.push(tableLines.slice(index, index + width));
    index += width;
  }
  const after = lines.slice(dueIndex).map((line) => nativeParagraph(line));
  const table = {
    table: {
      tableRows: rows.map((cells) => ({
        tableCells: cells.map((cell) => ({ content: [nativeParagraph(cell || "")] })),
      })),
    },
  };
  return {
    body: {
      content: [
        ...before,
        table,
        ...(duplicateHeader ? [table] : []),
        ...after,
      ],
    },
  };
}

async function stageExportFixture(business: InvoiceBusiness, kind: "stage1" | "stage2") {
  const invoiceNumber = business === "emoro"
    ? (kind === "stage1" ? "SYNTH-EMB-ST1-004" : "SYNTH-EMB-ST2-005")
    : (kind === "stage1" ? "SYNTH-EMP-ST1-004" : "SYNTH-EMP-ST2-005");
  const documentText = fullPageStageInvoice({ business, kind, invoiceNumber });
  const documentJson = nativeStageDocsJson(documentText);
  const extractedDocs = extractA9DocsText(documentJson);
  assert.equal(extractedDocs.split("STAGE / MILESTONE").length - 1, 1);
  assert.equal(extractedDocs.split(kind === "stage1" ? "STAGE 1 TAX INVOICE" : "STAGE 2 TAX INVOICE").length - 1, 1);
  const pdf = await renderTextPdf(documentText);
  const extracted = await extractA9PdfText(pdf);
  assert.match(extracted, /STAGE \/ MILESTONE/);
  assert.match(extracted, kind === "stage1" ? /STAGE 1 TAX INVOICE/ : /STAGE 2 TAX INVOICE/);
  const rendered = await renderPair(business, kind, invoiceNumber);
  const amounts = business === "emoro"
    ? { amountExGstCents: 1045000, amountIncGstCents: 1149500 }
    : { amountExGstCents: 820000, amountIncGstCents: 902000 };
  const file: DriveFile = {
    id: A9_V4_COPY_MAPPING[business][kind],
    parents: [A9_ISOLATED_FOLDER_ID],
    shared: false,
    revisionId: "rev-live-1",
    version: "17",
    modifiedTime: "2026-12-27T01:00:00.000Z",
    mimeType: A9_NATIVE_DOC_MIME,
    pdf,
    documentText,
    documentJson,
  };
  const files = new Map<string, DriveFile>([[file.id, file]]);
  const companions = new Map<string, Uint8Array>([[A9_COMPANION_SOURCES[business][kind], rendered.companionPdf]]);
  return {
    business,
    kind,
    invoiceNumber,
    file,
    files,
    companions,
    confirmation: {
      business,
      invoiceNumber,
      ...amounts,
      liveRevisionId: file.revisionId,
      pdfSha256: sha256PdfBytes(pdf),
      companionSha256: sha256PdfBytes(rendered.companionPdf),
    },
  };
}

test("Stage 1 and Stage 2 revision-bound export validates pre and post Docs separately", async () => {
  for (const business of ["emoro", "emporo"] as const) {
    for (const kind of ["stage1", "stage2"] as const) {
      const fixture = await stageExportFixture(business, kind);
      const { adapter } = adapterFor(fixture.files, fixture.companions);
      const bound = await exportA9RevisionBoundPdf({
        adapter,
        business: fixture.business,
        kind,
        confirmation: fixture.confirmation,
      });
      assert.equal(bound.invoiceNumber, fixture.invoiceNumber);
      assert.equal(bound.kind, kind);
      assert.equal(bound.pdfSha256, fixture.confirmation.pdfSha256);
      assert.equal(bound.artifactProvenance, "live_export");
    }
  }
});

test("revision-bound export fails closed on a duplicated Stage header or pre/post text drift", async () => {
  const duplicated = await stageExportFixture("emoro", "stage1");
  duplicated.file.documentJson = nativeStageDocsJson(duplicated.file.documentText, true);
  const duplicatedText = extractA9DocsText(duplicated.file.documentJson);
  duplicated.file.documentText = duplicatedText;
  duplicated.file.pdf = await renderTextPdf(duplicatedText);
  duplicated.confirmation.pdfSha256 = sha256PdfBytes(duplicated.file.pdf);
  await assert.rejects(() => exportA9RevisionBoundPdf({
    adapter: adapterFor(duplicated.files, duplicated.companions).adapter,
    business: duplicated.business,
    kind: duplicated.kind,
    confirmation: duplicated.confirmation,
  }), /table header is duplicated/);

  const drifted = await stageExportFixture("emporo", "stage2");
  await assert.rejects(() => exportA9RevisionBoundPdf({
    adapter: adapterFor(drifted.files, drifted.companions, {
      onExport: (file) => {
        file.documentText = `${file.documentText}\nPost-export drift`;
        file.documentJson = nativeStageDocsJson(file.documentText);
      },
    }).adapter,
    business: drifted.business,
    kind: drifted.kind,
    confirmation: drifted.confirmation,
  }), /document text changed between pre-export and post-export/);
});

test("synthetic companion IDs are never sent to Drive files.get", async () => {
  const { files, companions } = await filesForAllCopies();
  const { adapter, drive } = adapterFor(files, companions);
  await assert.rejects(() => createA9ReadOnlyDocsAdapter({
    accessToken: TOKEN,
    fetchImpl: drive.fetchImpl,
  }).exportCompanionPdf({
    business: "emoro",
    kind: "general",
    companionSource: A9_COMPANION_SOURCES.emoro.general,
  }), /Local companion generator bytes are required/);
  const bytes = await adapter.exportCompanionPdf({
    business: "emoro",
    kind: "general",
    companionSource: A9_COMPANION_SOURCES.emoro.general,
  });
  assert.equal(bytes.byteLength > 0, true);
  assert.equal(drive.calls.some((call) => call.url.includes("a9-companion-")), false);
});
