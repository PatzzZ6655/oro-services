import { draftInvoiceFolder, invoiceTemplates } from "@/lib/platform/billing/invoice-copy";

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

export const A8_V4_TEST_FOLDER_ENV = "A8_V4_TEST_FOLDER_ID";
export const A8_V4_TEST_COPY_IDS_ENV = "A8_V4_TEST_COPY_IDS";

export type NativeV4WriteGate = {
  allowlist: ReadonlySet<string>;
  isolatedFolderId: string;
  copyParentFolderId: string;
};

export function originalInvoiceTemplateIdSet(): ReadonlySet<string> {
  return new Set(ORIGINAL_INVOICE_TEMPLATE_IDS);
}

export function makeDraftFolderIdSet(): ReadonlySet<string> {
  return new Set(MAKE_DRAFT_FOLDER_IDS);
}

export function parseNativeV4Allowlist(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

/**
 * Production mapping stays unchanged. The isolated executor only runs when a
 * dedicated folder ID and exactly 10 copy IDs are supplied.
 */
export function nativeV4GateFromEnv(
  env: Record<string, string | undefined> = process.env,
  copyParentFolderId = "",
): NativeV4WriteGate | null {
  const isolatedFolderId = (env[A8_V4_TEST_FOLDER_ENV] ?? "").trim();
  const ids = parseNativeV4Allowlist(env[A8_V4_TEST_COPY_IDS_ENV]);
  if (!isolatedFolderId || ids.length !== 10) return null;
  return {
    allowlist: new Set(ids),
    isolatedFolderId,
    copyParentFolderId: copyParentFolderId.trim() || isolatedFolderId,
  };
}

export function assertNativeV4WriteTarget(input: {
  sourceDocumentId: string;
  copyDocumentId: string;
  revisionId: string;
  gate: NativeV4WriteGate;
}): void {
  const originals = originalInvoiceTemplateIdSet();
  const makeFolders = makeDraftFolderIdSet();
  const source = input.sourceDocumentId.trim();
  const copy = input.copyDocumentId.trim();
  const folder = input.gate.isolatedFolderId.trim();
  const parent = input.gate.copyParentFolderId.trim();

  if (!source || !copy || !input.revisionId.trim()) {
    throw new Error("A separate invoice test copy and fresh revision are required.");
  }
  if (source === copy) {
    throw new Error("A separate invoice test copy and fresh revision are required.");
  }
  if (!folder || makeFolders.has(folder) || originals.has(folder)) {
    throw new Error("V4 writes require the dedicated private isolated folder.");
  }
  if (parent !== folder) {
    throw new Error("V4 writes require parent folder verification.");
  }
  if (originals.has(copy) || copy === FENCE_TEMPLATE_ID) {
    throw new Error("Original invoice templates are read-only.");
  }
  if (!originals.has(source) || source === FENCE_TEMPLATE_ID) {
    throw new Error("V4 copies must start from an approved original template.");
  }
  if (makeFolders.has(copy) || makeFolders.has(parent)) {
    throw new Error("Make and business folders are read-only.");
  }
  if (input.gate.allowlist.size !== 10 || !input.gate.allowlist.has(copy)) {
    throw new Error("V4 writes require the approved 10 test copy IDs.");
  }
  for (const id of input.gate.allowlist) {
    if (originals.has(id) || makeFolders.has(id) || id === FENCE_TEMPLATE_ID) {
      throw new Error("The approved test copy allowlist cannot include originals or Make folders.");
    }
  }
}
