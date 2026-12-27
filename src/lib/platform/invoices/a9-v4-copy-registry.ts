import {
  A8_ISOLATED_FOLDER_ID,
  FENCE_TEMPLATE_ID,
  ORIGINAL_INVOICE_TEMPLATE_IDS,
  PROTECTED_FOLDER_IDS,
  originalInvoiceTemplateIdSet,
  protectedFolderIdSet,
} from "@/lib/platform/invoices/native-v4-ids";
import type { NativeV4CopyMapping } from "@/lib/platform/invoices/native-v4-ids";
import type { InvoiceBusiness, InvoiceKind } from "@/lib/platform/invoices/tokens";

/**
 * Phase 9A hard-locked isolated Design A v2 copies. Resolution is by
 * (business, kind) only. Caller-supplied doc IDs, folders, brands, kinds, or
 * revisions are rejected. These IDs are the verified private F-A9-05 copies,
 * not the original templates or the superseded 09:05 Design A copies.
 *
 * Emoro general SYNTH-EMB-GEN-001, final SYNTH-EMB-FIN-002, deposit
 * SYNTH-EMB-DEP-003, stage1 SYNTH-EMB-ST1-004, stage2 SYNTH-EMB-ST2-005.
 * Emporo general SYNTH-EMP-GEN-001, final SYNTH-EMP-FIN-002, deposit
 * SYNTH-EMP-DEP-003, stage1 SYNTH-EMP-ST1-004, stage2 SYNTH-EMP-ST2-005.
 */
export const A9_V4_COPY_MAPPING: NativeV4CopyMapping = {
  emoro: {
    general: "1Ywtc6ELNAibRcUMB55M_4SZOkiIi8zhqQZQ2cE7fQtI",
    final: "13B8m-J3QbkdTHZkSzLrbN2-pvWk-j-Vn37pWmsarurI",
    deposit: "1cX1TK6_A_2x0QYFHpoonAZSbQb9C7GG3pvND0EJojD4",
    stage1: "1m3DztfNM28tE5Pxyo9pG8UQ3ozvsUjWpq7LVuKVOl3s",
    stage2: "1zaOVsr346shXrrj0AoiCpe7taDGycnFUboxI4nF3wio",
  },
  emporo: {
    general: "10AMzCeWsX8dkoxFMI84x2kDOtOsb01_hdS41YRZrj28",
    final: "1NZbBV6oyfHYQi6wpohgMWU-b5Ni86LIpDndWkApqYzQ",
    deposit: "1kxPc45RTyZPXajD4cqMy34ptuDIv17tcHUNIyoO8UZU",
    stage1: "14paFd6tYNJZ95oc3x3wPKGB2Qc9gGZmKmqyo4uFLMj8",
    stage2: "15UKGafPEC4t4LaVARQKprJURakie1tKd0vrsEj1-oR0",
  },
};

export const A9_ISOLATED_FOLDER_ID = A8_ISOLATED_FOLDER_ID;

export type A9TrustedCopy = {
  docId: string;
  parentFolderId: typeof A9_ISOLATED_FOLDER_ID;
  business: InvoiceBusiness;
  kind: InvoiceKind;
};

const CALLER_OVERRIDE_KEYS = [
  "docId",
  "documentId",
  "copyId",
  "copyDocumentId",
  "parentFolderId",
  "folderId",
  "isolatedFolderId",
  "registry",
  "mapping",
  "revisionId",
  "liveRevisionId",
  "expectedRevisionId",
  "headRevisionId",
] as const;

function isInvoiceBusiness(value: unknown): value is InvoiceBusiness {
  return value === "emoro" || value === "emporo";
}

function isInvoiceKind(value: unknown): value is InvoiceKind {
  return value === "general" || value === "deposit" || value === "stage1" || value === "stage2" || value === "final";
}

export function a9MappedCopyIds(): string[] {
  return (["emoro", "emporo"] as const).flatMap((business) =>
    (["general", "deposit", "stage1", "stage2", "final"] as const).map((kind) => A9_V4_COPY_MAPPING[business][kind]),
  );
}

export function a9CopyIdSet(): ReadonlySet<string> {
  return new Set(a9MappedCopyIds());
}

export function assertA9CopyMappingIntegrity(): void {
  const mapped = a9MappedCopyIds();
  const originals = originalInvoiceTemplateIdSet();
  const folders = protectedFolderIdSet();
  if (mapped.length !== 10 || new Set(mapped).size !== 10) {
    throw new Error("A9 trusted registry requires the exact 10 isolated V4 copies.");
  }
  for (const id of mapped) {
    if (!id || originals.has(id) || folders.has(id) || id === FENCE_TEMPLATE_ID) {
      throw new Error("A9 trusted registry cannot include originals or protected folders.");
    }
  }
  if (ORIGINAL_INVOICE_TEMPLATE_IDS.length !== 11 || PROTECTED_FOLDER_IDS.length !== 4) {
    throw new Error("A9 trusted registry requires the original 11 templates and 4 protected folders to stay rejected.");
  }
}

/**
 * Reject any caller-supplied registry, document, folder, brand, kind, or
 * revision override. The server-side registry is the only source of truth.
 */
export function rejectA9CallerRegistryOverride(input: Record<string, unknown> | null | undefined): void {
  if (!input) return;
  for (const key of CALLER_OVERRIDE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(input, key) && input[key] !== undefined) {
      throw new Error("Caller-supplied registry, document, folder, or revision overrides are rejected.");
    }
  }
}

export function resolveA9TrustedCopy(input: {
  business: unknown;
  kind: unknown;
} & Record<string, unknown>): A9TrustedCopy {
  rejectA9CallerRegistryOverride(input);
  assertA9CopyMappingIntegrity();
  if (!isInvoiceBusiness(input.business) || !isInvoiceKind(input.kind)) {
    throw new Error("Trusted registry resolves copies by business and kind only.");
  }
  const docId = A9_V4_COPY_MAPPING[input.business][input.kind];
  if (!docId || originalInvoiceTemplateIdSet().has(docId) || protectedFolderIdSet().has(docId)) {
    throw new Error("Trusted registry copy is not an isolated V4 document.");
  }
  return {
    docId,
    parentFolderId: A9_ISOLATED_FOLDER_ID,
    business: input.business,
    kind: input.kind,
  };
}

export function lookupA9TrustedCopyByDocId(docId: string): A9TrustedCopy | null {
  const id = docId.trim();
  if (!id) return null;
  if (originalInvoiceTemplateIdSet().has(id) || protectedFolderIdSet().has(id) || id === FENCE_TEMPLATE_ID) {
    return null;
  }
  for (const business of ["emoro", "emporo"] as const) {
    for (const kind of ["general", "deposit", "stage1", "stage2", "final"] as const) {
      if (A9_V4_COPY_MAPPING[business][kind] === id) {
        return { docId: id, parentFolderId: A9_ISOLATED_FOLDER_ID, business, kind };
      }
    }
  }
  return null;
}
