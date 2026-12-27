import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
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
      return jsonResponse({
        documentId: file.id,
        revisionId: file.revisionId,
        title: "Synthetic isolated copy",
        body: { content: [{ paragraph: { elements: [{ textRun: { content: file.documentText } }] } }] },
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
  assert.equal(A9_V4_COPY_MAPPING.emoro.general, "1u6drYGGGAvxpOowLkcvlhnV4mgNzENdXB-yicfX6pV4");
  assert.equal(A9_V4_COPY_MAPPING.emoro.final, "1gK5Vwe4fl4GiBeYThWoBDA6N_H02lQbz_z7A8sPjxRQ");
  assert.equal(A9_V4_COPY_MAPPING.emoro.deposit, "1a3HVwgNghMKicIZLv1NqXzJqQQUIjhBDc3X74OTfRCA");
  assert.equal(A9_V4_COPY_MAPPING.emoro.stage1, "1QNWq1NxUzQxWrXBpanmzAoCb8j2HXN57b10ewFnJnuM");
  assert.equal(A9_V4_COPY_MAPPING.emoro.stage2, "1sxA2HBcROhFDO3K72P3UnzRuYxJ6K33wXTN9bEPKFPU");
  assert.equal(A9_V4_COPY_MAPPING.emporo.general, "1v1B5Rtn7mfT0WAIPdTv6tek8kxn-w7bUUQcf_SSF4gM");
  assert.equal(A9_V4_COPY_MAPPING.emporo.final, "1W5QN_EEncPqUOOWXk7_l18QZySXs5tt7BHSCMFCapbQ");
  assert.equal(A9_V4_COPY_MAPPING.emporo.deposit, "1YZJ5xpDvcmxYogygER9QrIkChr9BJJTRbLdLRpVF3Kw");
  assert.equal(A9_V4_COPY_MAPPING.emporo.stage1, "11RZzT2VKBPsYaNv3a6YTd0xCUiYPflMrIQa_4XglFbU");
  assert.equal(A9_V4_COPY_MAPPING.emporo.stage2, "1x9vCi5vTQQirTVKmSqVKMX-CaSz7TI4_KVoy6SkkAaU");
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
