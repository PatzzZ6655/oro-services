import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { invoiceTemplates, draftInvoiceFolder } from "@/lib/platform/billing/invoice-copy";
import { nativeV4CopyBatch, type NativeInvoiceSnapshot } from "@/lib/platform/invoices/native-doc-v4";
import {
  FENCE_TEMPLATE_ID,
  ORIGINAL_INVOICE_TEMPLATE_IDS,
  assertNativeV4WriteTarget,
  nativeV4GateFromEnv,
} from "@/lib/platform/invoices/native-v4-ids";
import {
  brandEvidenceFromSynthetic,
  nativeV4BrandSpec,
  verifyNativeV4BrandIdentity,
} from "@/lib/platform/invoices/native-v4-brand";
import { executeNativeV4Copy } from "@/lib/platform/invoices/native-v4-executor";
import type { InvoiceBusiness, InvoiceKind } from "@/lib/platform/invoices/tokens";

const FOLDER = "a8-isolated-folder";
const COPIES = Array.from({ length: 10 }, (_, index) => `a8-copy-${index + 1}`);
const GATE = {
  allowlist: new Set(COPIES),
  isolatedFolderId: FOLDER,
  copyParentFolderId: FOLDER,
};

function snapshot(documentId: string, revisionId = "rev-1"): NativeInvoiceSnapshot {
  return {
    documentId,
    revisionId,
    tabId: "t.0",
    content: [{
      startIndex: 1,
      endIndex: 4,
      paragraph: { elements: [{ textRun: { content: "x" } }] },
    }],
  };
}

test("original 11 templates, Fence, and Make folders stay read-only", () => {
  assert.equal(ORIGINAL_INVOICE_TEMPLATE_IDS.length, 11);
  assert.equal(ORIGINAL_INVOICE_TEMPLATE_IDS.includes(FENCE_TEMPLATE_ID), true);
  for (const id of ORIGINAL_INVOICE_TEMPLATE_IDS) {
    assert.throws(() => nativeV4CopyBatch("source-ok", snapshot(id), []), /separate invoice test copy|Original/);
    assert.throws(() => assertNativeV4WriteTarget({
      sourceDocumentId: invoiceTemplates.emoro.general,
      copyDocumentId: id,
      revisionId: "rev-1",
      gate: GATE,
    }), /Original|allowlist|read-only|fresh revision|separate invoice/);
  }
  assert.throws(() => assertNativeV4WriteTarget({
    sourceDocumentId: invoiceTemplates.emoro.general,
    copyDocumentId: COPIES[0]!,
    revisionId: "rev-1",
    gate: { ...GATE, isolatedFolderId: draftInvoiceFolder.emoro, copyParentFolderId: draftInvoiceFolder.emoro },
  }), /isolated folder|Make/);
  assert.throws(() => assertNativeV4WriteTarget({
    sourceDocumentId: invoiceTemplates.emoro.general,
    copyDocumentId: "unlisted-doc",
    revisionId: "rev-1",
    gate: GATE,
  }), /approved 10/);
  assert.throws(() => assertNativeV4WriteTarget({
    sourceDocumentId: invoiceTemplates.emoro.general,
    copyDocumentId: COPIES[0]!,
    revisionId: "rev-1",
    gate: { ...GATE, copyParentFolderId: "other-folder" },
  }), /parent folder/);
  assert.equal(nativeV4GateFromEnv({}), null);
});

test("allowlisted copy with matching parent folder is accepted", () => {
  assert.doesNotThrow(() => assertNativeV4WriteTarget({
    sourceDocumentId: invoiceTemplates.emoro.general,
    copyDocumentId: COPIES[0]!,
    revisionId: "rev-1",
    gate: GATE,
  }));
  const batch = nativeV4CopyBatch(invoiceTemplates.emoro.general, snapshot(COPIES[0]!), [{ updateTextStyle: {} }], GATE);
  assert.equal(batch.documentId, COPIES[0]);
  assert.equal(batch.writeControl.requiredRevisionId, "rev-1");
});

test("brand verification catches cross-brand mixups without printing bank numbers", () => {
  const emoroLogo = createHash("sha256").update(readFileSync("public/logos/emoro-building.png")).digest("hex");
  const emporoLogo = createHash("sha256").update(readFileSync("public/logos/emporo-plumbing.png")).digest("hex");
  const doc: NativeInvoiceSnapshot = {
    documentId: COPIES[0]!,
    revisionId: "rev-1",
    tabId: "t.0",
    content: [
      {
        startIndex: 1,
        endIndex: 20,
        table: {
          rows: 1,
          columns: 1,
          tableRows: [{
            tableCells: [{
              content: [{
                startIndex: 2,
                endIndex: 3,
                paragraph: { elements: [{ inlineObjectElement: true }] },
              }],
            }],
          }],
        },
      },
    ],
  };
  const spec = nativeV4BrandSpec("emoro", emoroLogo);
  verifyNativeV4BrandIdentity(doc, spec, brandEvidenceFromSynthetic({
    business: "emoro",
    logoSha256: emoroLogo,
    accentHex: "#826236",
  }));
  assert.throws(() => verifyNativeV4BrandIdentity(doc, spec, brandEvidenceFromSynthetic({
    business: "emporo",
    logoSha256: emporoLogo,
    accentHex: "#45697D",
  })), /could not be verified/);
  assert.throws(() => verifyNativeV4BrandIdentity(doc, spec, {
    ...brandEvidenceFromSynthetic({ business: "emoro", logoSha256: emoroLogo, accentHex: "#826236" }),
    accentHex: "#45697D",
  }), /accent/);
  const source = readFileSync(new URL("../src/lib/platform/invoices/native-v4-brand.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /console\.(log|info|debug)/);
});

test("executor requires fresh revision readback and never targets originals", async () => {
  const revisions = new Map<string, number>([[COPIES[0]!, 1]]);
  const adapter = {
    async read(documentId: string) {
      const n = revisions.get(documentId) ?? 1;
      return {
        documentId,
        revisionId: `rev-${n}`,
        tabId: "t.0",
        parentFolderId: FOLDER,
        content: [] as NativeInvoiceSnapshot["content"],
      };
    },
    async batchUpdate(documentId: string) {
      revisions.set(documentId, (revisions.get(documentId) ?? 1) + 1);
    },
  };
  await assert.rejects(() => executeNativeV4Copy({
    sourceDocumentId: invoiceTemplates.emoro.general,
    copyDocumentId: invoiceTemplates.emoro.general,
    business: "emoro" as InvoiceBusiness,
    kind: "general" as InvoiceKind,
    gate: GATE,
    adapter,
    brand: nativeV4BrandSpec("emoro", "logo"),
    evidence: brandEvidenceFromSynthetic({ business: "emoro", logoSha256: "logo", accentHex: "#826236" }),
    images: { termsUri: "data:image/png;base64,aaa" },
  }));
});
