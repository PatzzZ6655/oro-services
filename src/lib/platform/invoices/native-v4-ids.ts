import { draftInvoiceFolder, invoiceTemplates } from "@/lib/platform/billing/invoice-copy";
import type { InvoiceBusiness, InvoiceKind } from "@/lib/platform/invoices/tokens";

/** Emoro Fence original. Kept untouched; A8 does not add a Fence invoice kind. */
export const FENCE_TEMPLATE_ID = "1j1uTLj53KRnTOweDWPocjPFVJ_uOb3025WZb6DEpKjw";

export const ORIGINAL_INVOICE_TEMPLATE_IDS: readonly string[] = [
  ...Object.values(invoiceTemplates.emoro),
  ...Object.values(invoiceTemplates.emporo),
  FENCE_TEMPLATE_ID,
];

export const MAKE_DRAFT_FOLDER_IDS: readonly string[] = [
  draftInvoiceFolder.emoro,
  draftInvoiceFolder.emporo,
];

/** Original template parent folders. Read-only. */
export const ORIGINAL_TEMPLATE_PARENT_FOLDER_IDS: readonly string[] = [
  "1w62Hbo-wA6WLsFhqFHKRZe1AO6DWlAnQ",
  "1lTlujtPlCH_GosAHBHuQrtpy8vbHv3dx",
];

/** Registered private isolated A8 folder. The only allowed V4 write parent. */
export const A8_ISOLATED_FOLDER_ID = "1Y8tI_Hujt_uvMTOKcijVBT5rmbP09P1G";

export const PROTECTED_FOLDER_IDS: readonly string[] = [
  ...MAKE_DRAFT_FOLDER_IDS,
  ...ORIGINAL_TEMPLATE_PARENT_FOLDER_IDS,
];

export const A8_V4_TEST_FOLDER_ENV = "A8_V4_TEST_FOLDER_ID";
export const A8_V4_TEST_COPY_IDS_ENV = "A8_V4_TEST_COPY_IDS";

export const A8_V4_KINDS = ["general", "deposit", "stage1", "stage2", "final"] as const;

export type NativeV4CopyMapping = {
  emoro: Record<(typeof A8_V4_KINDS)[number], string>;
  emporo: Record<(typeof A8_V4_KINDS)[number], string>;
};

export type NativeV4WriteGate = {
  mapping: NativeV4CopyMapping;
  isolatedFolderId: string;
  copyParentFolderId: string;
  business: InvoiceBusiness;
  kind: InvoiceKind;
};

export function originalInvoiceTemplateIdSet(): ReadonlySet<string> {
  return new Set(ORIGINAL_INVOICE_TEMPLATE_IDS);
}

export function protectedFolderIdSet(): ReadonlySet<string> {
  return new Set(PROTECTED_FOLDER_IDS);
}

export function parseNativeV4Allowlist(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

export function nativeV4MappingFromCopyIds(ids: readonly string[]): NativeV4CopyMapping | null {
  if (ids.length !== 10 || new Set(ids).size !== 10) return null;
  return {
    emoro: {
      general: ids[0]!,
      deposit: ids[1]!,
      stage1: ids[2]!,
      stage2: ids[3]!,
      final: ids[4]!,
    },
    emporo: {
      general: ids[5]!,
      deposit: ids[6]!,
      stage1: ids[7]!,
      stage2: ids[8]!,
      final: ids[9]!,
    },
  };
}

export function nativeV4MappedCopyIds(mapping: NativeV4CopyMapping): string[] {
  return A8_V4_KINDS.flatMap((kind) => [mapping.emoro[kind], mapping.emporo[kind]]);
}

export function expectedNativeV4Source(business: InvoiceBusiness, kind: InvoiceKind): string {
  return invoiceTemplates[business][kind];
}

/**
 * Production mapping stays unchanged. Isolated writes require the registered
 * folder and a complete 1-to-1 copy mapping.
 */
export function nativeV4GateFromEnv(
  env: Record<string, string | undefined> = process.env,
  input: { business: InvoiceBusiness; kind: InvoiceKind; copyParentFolderId?: string },
): NativeV4WriteGate | null {
  const isolatedFolderId = (env[A8_V4_TEST_FOLDER_ENV] ?? "").trim();
  const mapping = nativeV4MappingFromCopyIds(parseNativeV4Allowlist(env[A8_V4_TEST_COPY_IDS_ENV]));
  if (!mapping || isolatedFolderId !== A8_ISOLATED_FOLDER_ID) return null;
  return {
    mapping,
    isolatedFolderId,
    copyParentFolderId: (input.copyParentFolderId ?? isolatedFolderId).trim(),
    business: input.business,
    kind: input.kind,
  };
}

export function assertNativeV4WriteTarget(input: {
  sourceDocumentId: string;
  copyDocumentId: string;
  revisionId: string;
  liveParentFolderId: string;
  gate: NativeV4WriteGate;
}): void {
  if (!input.gate) throw new Error("V4 writes require a mandatory write gate.");
  const originals = originalInvoiceTemplateIdSet();
  const protectedFolders = protectedFolderIdSet();
  const source = input.sourceDocumentId.trim();
  const copy = input.copyDocumentId.trim();
  const folder = input.gate.isolatedFolderId.trim();
  const liveParent = input.liveParentFolderId.trim();
  const expectedSource = expectedNativeV4Source(input.gate.business, input.gate.kind);
  const expectedCopy = input.gate.mapping[input.gate.business][input.gate.kind];
  const mapped = nativeV4MappedCopyIds(input.gate.mapping);

  if (!source || !copy || !input.revisionId.trim()) {
    throw new Error("A separate invoice test copy and fresh revision are required.");
  }
  if (source === copy) {
    throw new Error("A separate invoice test copy and fresh revision are required.");
  }
  if (folder !== A8_ISOLATED_FOLDER_ID || protectedFolders.has(folder) || originals.has(folder)) {
    throw new Error("V4 writes require the registered private isolated folder.");
  }
  if (liveParent !== folder || protectedFolders.has(liveParent)) {
    throw new Error("V4 writes require live parent folder verification.");
  }
  if (originals.has(copy) || copy === FENCE_TEMPLATE_ID || originals.has(source) === false || source === FENCE_TEMPLATE_ID) {
    throw new Error("Original invoice templates are read-only.");
  }
  if (source !== expectedSource) {
    throw new Error("V4 copies must use the matching original template for this brand and kind.");
  }
  if (copy !== expectedCopy) {
    throw new Error("V4 writes require the mapped copy ID for this brand and kind.");
  }
  if (mapped.length !== 10 || new Set(mapped).size !== 10) {
    throw new Error("V4 writes require the approved 10 test copy IDs.");
  }
  for (const id of mapped) {
    if (!id || originals.has(id) || protectedFolders.has(id) || id === FENCE_TEMPLATE_ID) {
      throw new Error("The approved test copy mapping cannot include originals or protected folders.");
    }
  }
}
