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
  assertA9LiveIsolation,
  createA9ReadOnlyDocsAdapter,
  type A9DriveFetch,
} from "@/lib/platform/invoices/a9-live-docs-reader";
import { exportA9RevisionBoundPdf } from "@/lib/platform/invoices/a9-revision-bound-export";
import { sha256PdfBytes } from "@/lib/platform/invoices/native-v4-exported-pdf";
import {
  FENCE_TEMPLATE_ID,
  ORIGINAL_INVOICE_TEMPLATE_IDS,
  PROTECTED_FOLDER_IDS,
} from "@/lib/platform/invoices/native-v4-ids";

const TOKEN = "a9-test-drive-token";
const PDF = new TextEncoder().encode("%PDF-1.4\nsynthetic-a9-export\n");
const CONFIRMATION = {
  invoiceNumber: "TEST_INV_A9A",
  amountExGstCents: 12345,
  amountIncGstCents: 13580,
};

type DriveFile = {
  id: string;
  parents: string[];
  shared: boolean;
  headRevisionId: string;
  mimeType: string;
  pdf: Uint8Array;
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function pdfResponse(bytes: Uint8Array): Response {
  return new Response(Buffer.from(bytes), { status: 200, headers: { "content-type": "application/pdf" } });
}

function createMockDrive(files: Map<string, DriveFile>, hooks?: {
  onExport?: (file: DriveFile) => void;
  revisionAfterExport?: string;
}) {
  const calls: { method: string; url: string }[] = [];
  const fetchImpl: A9DriveFetch = async (url, init) => {
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ method, url });
    if (method !== "GET") return new Response("write blocked", { status: 405 });
    const parsed = new URL(url);
    const match = /\/files\/([^/]+)(?:\/(export|revisions))?$/.exec(parsed.pathname);
    if (!match) return new Response("missing", { status: 404 });
    const id = decodeURIComponent(match[1]!);
    const file = files.get(id);
    if (!file) return new Response("missing", { status: 404 });
    if (match[2] === "export") {
      hooks?.onExport?.(file);
      if (hooks?.revisionAfterExport) file.headRevisionId = hooks.revisionAfterExport;
      return pdfResponse(file.pdf);
    }
    if (match[2] === "revisions") {
      return jsonResponse({ revisions: [{ id: file.headRevisionId }] });
    }
    return jsonResponse({
      id: file.id,
      parents: file.parents,
      shared: file.shared,
      headRevisionId: file.headRevisionId,
      mimeType: file.mimeType,
    });
  };
  return { fetchImpl, calls };
}

function isolatedFile(docId: string, revision = "rev-live-1"): DriveFile {
  return {
    id: docId,
    parents: [A9_ISOLATED_FOLDER_ID],
    shared: false,
    headRevisionId: revision,
    mimeType: "application/vnd.google-apps.document",
    pdf: PDF,
  };
}

function filesForAllCopies(): Map<string, DriveFile> {
  return new Map(a9MappedCopyIds().map((id) => [id, isolatedFile(id)]));
}

test("A9 trusted registry is hard-locked to the 10 isolated copies and resolves by business and kind only", () => {
  assert.equal(a9MappedCopyIds().length, 10);
  assert.equal(new Set(a9MappedCopyIds()).size, 10);
  assert.equal(A9_V4_COPY_MAPPING.emoro.general, "1m1Rx9E34ZRoVKu3Qr2GN4XUIZxFZxuCo2izlhFi8cfM");
  assert.equal(A9_V4_COPY_MAPPING.emoro.final, "16vOkQ8enwwBqSkPue3QXTTZNDPVLEkq0ugU71OyF7MM");
  assert.equal(A9_V4_COPY_MAPPING.emoro.deposit, "1B8iJ217LfbDee9cO2nkECjiR2MHERXLi6hOo3qBzBHk");
  assert.equal(A9_V4_COPY_MAPPING.emoro.stage1, "1IZDsTl2GoTqfYwELqIHXu_fOF6sqKQ9RZFJ5Neh-84E");
  assert.equal(A9_V4_COPY_MAPPING.emoro.stage2, "17C4T8l-rUwnQdmYBenZ_hD4kijboYjqw5GaA7spkIBQ");
  assert.equal(A9_V4_COPY_MAPPING.emporo.general, "1Ngl5gHnLt-dFsJwTV69lhkvzZ_0TtZAc7bKAdYk2je0");
  assert.equal(A9_V4_COPY_MAPPING.emporo.final, "1uzyx_tcvAfaqvDdDg4XnMMlGIrPkLiz1JkHvdWglNTc");
  assert.equal(A9_V4_COPY_MAPPING.emporo.deposit, "16mz9IChYzezu2Iqd2aLgp4GF8HFYvTQLx-ZufSkr1no");
  assert.equal(A9_V4_COPY_MAPPING.emporo.stage1, "1Y3fViNT1Bkjx4WO1-xe0eAPEXTsVwN6MK7AFPvaEFZ4");
  assert.equal(A9_V4_COPY_MAPPING.emporo.stage2, "1B_8EifiOD14O_i1LHx-mUCs-OtBDGBg-q2_T2oISyjc");
  const resolved = resolveA9TrustedCopy({ business: "emoro", kind: "general" });
  assert.deepEqual(resolved, {
    docId: A9_V4_COPY_MAPPING.emoro.general,
    parentFolderId: A9_ISOLATED_FOLDER_ID,
    business: "emoro",
    kind: "general",
  });
  assert.equal(ORIGINAL_INVOICE_TEMPLATE_IDS.length, 11);
  assert.equal(PROTECTED_FOLDER_IDS.length, 4);
  for (const id of [...ORIGINAL_INVOICE_TEMPLATE_IDS, FENCE_TEMPLATE_ID, ...PROTECTED_FOLDER_IDS]) {
    assert.equal(lookupA9TrustedCopyByDocId(id), null);
    assert.equal(a9MappedCopyIds().includes(id), false);
  }
});

test("caller-supplied registry, docId, folder, brand, kind, or revision overrides are rejected", () => {
  assert.throws(() => resolveA9TrustedCopy({ business: "emoro", kind: "general", docId: A9_V4_COPY_MAPPING.emoro.general }), /overrides are rejected/);
  assert.throws(() => resolveA9TrustedCopy({ business: "emoro", kind: "general", parentFolderId: A9_ISOLATED_FOLDER_ID }), /overrides are rejected/);
  assert.throws(() => resolveA9TrustedCopy({ business: "emoro", kind: "general", registry: {} }), /overrides are rejected/);
  assert.throws(() => resolveA9TrustedCopy({ business: "emoro", kind: "general", revisionId: "rev-1" }), /overrides are rejected/);
  assert.throws(() => resolveA9TrustedCopy({ business: "emoro", kind: "fence" }), /business and kind only/);
});

test("read-only adapter reads metadata and revisions and never issues a write", async () => {
  const drive = createMockDrive(filesForAllCopies());
  const adapter = createA9ReadOnlyDocsAdapter({ accessToken: TOKEN, fetchImpl: drive.fetchImpl });
  assert.equal(adapter.capability, "read-only");
  const metadata = await adapter.readMetadata({ business: "emporo", kind: "final" });
  assert.equal(metadata.docId, A9_V4_COPY_MAPPING.emporo.final);
  assert.equal(metadata.parentFolderId, A9_ISOLATED_FOLDER_ID);
  assert.equal(metadata.shared, false);
  assert.equal(metadata.headRevisionId, "rev-live-1");
  const revisions = await adapter.listRevisions({ business: "emporo", kind: "final" });
  assert.deepEqual(revisions, ["rev-live-1"]);
  const source = readFileSync(new URL("../src/lib/platform/invoices/a9-live-docs-reader.ts", import.meta.url), "utf8");
  assert.equal(source.includes("method: \"POST\""), false);
  assert.equal(source.includes("method: \"PATCH\""), false);
  assert.equal(source.includes("/permissions"), false);
  assert.equal(drive.calls.every((call) => call.method === "GET"), true);
  assert.equal(drive.calls.some((call) => call.url.includes("googleapis.com")), true);
});

test("live isolation rejects wrong parent, extra parents, shared copies, and original templates", async () => {
  const general = A9_V4_COPY_MAPPING.emoro.general;
  const wrongParent = filesForAllCopies();
  wrongParent.set(general, { ...isolatedFile(general), parents: ["1w62Hbo-wA6WLsFhqFHKRZe1AO6DWlAnQ"] });
  const adapterWrong = createA9ReadOnlyDocsAdapter({
    accessToken: TOKEN,
    fetchImpl: createMockDrive(wrongParent).fetchImpl,
  });
  await assert.rejects(() => adapterWrong.readMetadata({ business: "emoro", kind: "general" }), /parent folder/);

  const extraParent = filesForAllCopies();
  extraParent.set(general, { ...isolatedFile(general), parents: [A9_ISOLATED_FOLDER_ID, "extra-folder"] });
  const adapterExtra = createA9ReadOnlyDocsAdapter({
    accessToken: TOKEN,
    fetchImpl: createMockDrive(extraParent).fetchImpl,
  });
  await assert.rejects(() => adapterExtra.readMetadata({ business: "emoro", kind: "general" }), /parent folder/);

  const shared = filesForAllCopies();
  shared.set(general, { ...isolatedFile(general), shared: true });
  const adapterShared = createA9ReadOnlyDocsAdapter({
    accessToken: TOKEN,
    fetchImpl: createMockDrive(shared).fetchImpl,
  });
  await assert.rejects(() => adapterShared.readMetadata({ business: "emoro", kind: "general" }), /unshared/);

  assert.throws(() => assertA9LiveIsolation({
    docId: invoiceTemplates.emoro.general,
    parents: [A9_ISOLATED_FOLDER_ID],
    shared: false,
    headRevisionId: "rev-1",
  }), /Original invoice templates/);
  assert.throws(() => assertA9LiveIsolation({
    docId: FENCE_TEMPLATE_ID,
    parents: [A9_ISOLATED_FOLDER_ID],
    shared: false,
    headRevisionId: "rev-1",
  }), /Original invoice templates/);
});

test("pre/post export revision binding hashes the exported PDF and matches editor confirmation", async () => {
  const drive = createMockDrive(filesForAllCopies());
  const adapter = createA9ReadOnlyDocsAdapter({ accessToken: TOKEN, fetchImpl: drive.fetchImpl });
  const bound = await exportA9RevisionBoundPdf({
    adapter,
    business: "emoro",
    kind: "deposit",
    confirmation: { ...CONFIRMATION, liveRevisionId: "rev-live-1", pdfSha256: sha256PdfBytes(PDF) },
    expectedRevisionId: "rev-live-1",
  });
  assert.equal(bound.liveRevisionId, "rev-live-1");
  assert.equal(bound.pdfSha256, sha256PdfBytes(PDF));
  assert.equal(bound.business, "emoro");
  assert.equal(bound.kind, "deposit");
  assert.equal(bound.invoiceNumber, "TEST_INV_A9A");
  assert.equal(bound.amountExGstCents, 12345);
  assert.equal(bound.amountIncGstCents, 13580);
  assert.equal(bound.docId, A9_V4_COPY_MAPPING.emoro.deposit);
  const methods = drive.calls.map((call) => `${call.method} ${new URL(call.url).pathname}`);
  assert.equal(methods.filter((item) => item.includes("/export")).length, 1);
  assert.equal(drive.calls.every((call) => call.method === "GET"), true);
});

test("revision drift between pre-export and post-export fails closed", async () => {
  const drive = createMockDrive(filesForAllCopies(), { revisionAfterExport: "rev-live-2" });
  const adapter = createA9ReadOnlyDocsAdapter({ accessToken: TOKEN, fetchImpl: drive.fetchImpl });
  await assert.rejects(() => exportA9RevisionBoundPdf({
    adapter,
    business: "emoro",
    kind: "general",
    confirmation: CONFIRMATION,
  }), /changed between pre-export and post-export/);
});

test("forged SHA, pinned revision mismatch, and caller docId fail closed", async () => {
  const drive = createMockDrive(filesForAllCopies());
  const adapter = createA9ReadOnlyDocsAdapter({ accessToken: TOKEN, fetchImpl: drive.fetchImpl });
  await assert.rejects(() => exportA9RevisionBoundPdf({
    adapter,
    business: "emoro",
    kind: "general",
    confirmation: { ...CONFIRMATION, pdfSha256: "0".repeat(64) },
  }), /SHA-256/);
  await assert.rejects(() => exportA9RevisionBoundPdf({
    adapter,
    business: "emoro",
    kind: "general",
    confirmation: CONFIRMATION,
    expectedRevisionId: "rev-other",
  }), /Pinned revision/);
  await assert.rejects(() => exportA9RevisionBoundPdf({
    adapter,
    business: "emoro",
    kind: "general",
    confirmation: CONFIRMATION,
    docId: A9_V4_COPY_MAPPING.emoro.general,
  }), /overrides are rejected/);
  await assert.rejects(() => exportA9RevisionBoundPdf({
    adapter,
    business: "emoro",
    kind: "general",
    confirmation: CONFIRMATION,
    docId: invoiceTemplates.emoro.general,
  }), /overrides are rejected/);
});
