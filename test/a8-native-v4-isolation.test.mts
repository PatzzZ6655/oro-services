import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { invoiceTemplates, draftInvoiceFolder } from "@/lib/platform/billing/invoice-copy";
import { nativeV4CopyBatch, type NativeInvoiceSnapshot } from "@/lib/platform/invoices/native-doc-v4";
import {
  A8_ISOLATED_FOLDER_ID,
  FENCE_TEMPLATE_ID,
  ORIGINAL_INVOICE_TEMPLATE_IDS,
  ORIGINAL_TEMPLATE_PARENT_FOLDER_IDS,
  assertNativeV4WriteTarget,
  nativeV4GateFromEnv,
  nativeV4MappingFromCopyIds,
  type NativeV4WriteGate,
} from "@/lib/platform/invoices/native-v4-ids";
import { nativeV4BrandSpec, verifyNativeV4BrandIdentity } from "@/lib/platform/invoices/native-v4-brand";
import { NATIVE_V4_ACCENT_HEX } from "@/lib/platform/invoices/native-v4-spec";
import { executeNativeV4Copy } from "@/lib/platform/invoices/native-v4-executor";
import { invoiceEditorEntity } from "@/lib/platform/invoices/editor/entities";
import type { InvoiceBusiness, InvoiceKind } from "@/lib/platform/invoices/tokens";

const COPIES = Array.from({ length: 10 }, (_, index) => `a8-copy-${index + 1}`);
const MAPPING = nativeV4MappingFromCopyIds(COPIES)!;
const GATE: NativeV4WriteGate = {
  mapping: MAPPING,
  isolatedFolderId: A8_ISOLATED_FOLDER_ID,
  copyParentFolderId: A8_ISOLATED_FOLDER_ID,
  business: "emoro",
  kind: "general",
};

function logo(business: InvoiceBusiness): Buffer {
  return readFileSync(business === "emoro" ? "public/logos/emoro-building.png" : "public/logos/emporo-plumbing.png");
}

function brandSnapshot(business: InvoiceBusiness, documentId: string, revisionId = "rev-1"): NativeInvoiceSnapshot {
  const entity = invoiceEditorEntity(business);
  const other = invoiceEditorEntity(business === "emoro" ? "emporo" : "emoro");
  void other;
  return {
    documentId,
    revisionId,
    tabId: "t.0",
    parentFolderId: A8_ISOLATED_FOLDER_ID,
    logoBytes: logo(business),
    accentHex: business === "emoro" ? NATIVE_V4_ACCENT_HEX.emoro : NATIVE_V4_ACCENT_HEX.emporo,
    content: [{
      startIndex: 1,
      endIndex: 200,
      paragraph: {
        elements: [{
          textRun: {
            content: `${entity.legalName}\nABN: ${entity.abn}\nAccount Name: ${entity.bank.accountName}\nBSB: ${entity.bank.bsb}\nAccount Number: ${entity.bank.accountNumber}\n`,
          },
        }, { inlineObjectElement: true }],
      },
    }],
  };
}

test("mandatory gate rejects originals, Fence, protected folders, and unlisted copies", () => {
  assert.equal(ORIGINAL_INVOICE_TEMPLATE_IDS.length, 11);
  assert.equal(ORIGINAL_INVOICE_TEMPLATE_IDS.includes(FENCE_TEMPLATE_ID), true);
  for (const id of ORIGINAL_INVOICE_TEMPLATE_IDS) {
    assert.throws(() => nativeV4CopyBatch(invoiceTemplates.emoro.general, brandSnapshot("emoro", id), [], GATE), /Original|mapped|gate|read-only|separate invoice/);
  }
  for (const folder of [...ORIGINAL_TEMPLATE_PARENT_FOLDER_IDS, draftInvoiceFolder.emoro, draftInvoiceFolder.emporo]) {
    assert.throws(() => assertNativeV4WriteTarget({
      sourceDocumentId: invoiceTemplates.emoro.general,
      copyDocumentId: COPIES[0]!,
      revisionId: "rev-1",
      liveParentFolderId: folder,
      gate: { ...GATE, isolatedFolderId: folder },
    }), /isolated folder|parent folder|protected/);
  }
  assert.throws(() => nativeV4CopyBatch(invoiceTemplates.emoro.general, brandSnapshot("emoro", COPIES[0]!), [], undefined as never), /mandatory write gate/);
  assert.throws(() => assertNativeV4WriteTarget({
    sourceDocumentId: invoiceTemplates.emoro.deposit,
    copyDocumentId: COPIES[0]!,
    revisionId: "rev-1",
    liveParentFolderId: A8_ISOLATED_FOLDER_ID,
    gate: GATE,
  }), /matching original template/);
  assert.equal(nativeV4GateFromEnv({}, { business: "emoro", kind: "general" }), null);
});

test("mapped copy with live registered parent folder is accepted", () => {
  assert.doesNotThrow(() => assertNativeV4WriteTarget({
    sourceDocumentId: invoiceTemplates.emoro.general,
    copyDocumentId: COPIES[0]!,
    revisionId: "rev-1",
    liveParentFolderId: A8_ISOLATED_FOLDER_ID,
    gate: GATE,
  }));
  const batch = nativeV4CopyBatch(invoiceTemplates.emoro.general, brandSnapshot("emoro", COPIES[0]!), [{ updateTextStyle: {} }], GATE);
  assert.equal(batch.documentId, COPIES[0]);
});

test("brand verification uses snapshot bytes and rejects mixed-brand snapshots", () => {
  const emoroLogo = createHash("sha256").update(logo("emoro")).digest("hex");
  const spec = nativeV4BrandSpec("emoro", emoroLogo);
  verifyNativeV4BrandIdentity(brandSnapshot("emoro", COPIES[0]!), spec);
  assert.throws(() => verifyNativeV4BrandIdentity(brandSnapshot("emporo", COPIES[0]!), spec), /could not be verified/);
  const mixed = brandSnapshot("emporo", COPIES[0]!);
  mixed.logoBytes = logo("emoro");
  mixed.accentHex = "#826236";
  assert.throws(() => verifyNativeV4BrandIdentity(mixed, spec), /could not be verified/);
  const source = readFileSync(new URL("../src/lib/platform/invoices/native-v4-brand.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /console\.(log|info|debug)/);
  assert.doesNotMatch(source, /evidence\.text/);
});

test("executor rejects originals and requires advancing live readback", async () => {
  const adapter = {
    async read(documentId: string) {
      return { ...brandSnapshot("emoro", documentId), parentFolderId: A8_ISOLATED_FOLDER_ID, logoBytes: logo("emoro"), accentHex: "#826236" };
    },
    async batchUpdate() {},
  };
  await assert.rejects(() => executeNativeV4Copy({
    sourceDocumentId: invoiceTemplates.emoro.general,
    copyDocumentId: invoiceTemplates.emoro.general,
    business: "emoro" as InvoiceBusiness,
    kind: "general" as InvoiceKind,
    gate: GATE,
    adapter,
    expectedLogoSha256: createHash("sha256").update(logo("emoro")).digest("hex"),
    images: { termsUri: "data:image/png;base64,aaa" },
  }));
});
