import {
  a9CopyIdSet,
  resolveA9TrustedCopy,
} from "@/lib/platform/invoices/a9-v4-copy-registry";
import {
  A8_ISOLATED_FOLDER_ID,
  FENCE_TEMPLATE_ID,
  originalInvoiceTemplateIdSet,
  protectedFolderIdSet,
} from "@/lib/platform/invoices/native-v4-ids";
import { sha256PdfBytes } from "@/lib/platform/invoices/native-v4-exported-pdf";
import type { InvoiceBusiness, InvoiceKind } from "@/lib/platform/invoices/tokens";

export type A9DriveFileCompanionSource = {
  sourceKind: "drive_file";
  sourceId: string;
  fileId: string;
  parentFolderId: string;
  business: InvoiceBusiness;
  kind: InvoiceKind;
  role: "work-summary";
};

export type A9LocalGeneratorCompanionSource = {
  sourceKind: "local_generator";
  sourceId: string;
  generatorId: string;
  filename: string;
  bytes: Uint8Array;
  sha256: string;
  business: InvoiceBusiness;
  kind: InvoiceKind;
  role: "work-summary";
};

export type A9CompanionSource = A9DriveFileCompanionSource | A9LocalGeneratorCompanionSource;

const KINDS = ["general", "deposit", "stage1", "stage2", "final"] as const;
const BUSINESSES = ["emoro", "emporo"] as const;

/**
 * Local Work Summary generators. These IDs are never Google Drive file IDs and
 * must never be passed to Drive files.get.
 */
export const A9_COMPANION_SOURCES: Record<InvoiceBusiness, Record<InvoiceKind, string>> = {
  emoro: {
    general: "a9-companion-emoro-general-work-summary",
    deposit: "a9-companion-emoro-deposit-work-summary",
    stage1: "a9-companion-emoro-stage1-work-summary",
    stage2: "a9-companion-emoro-stage2-work-summary",
    final: "a9-companion-emoro-final-work-summary",
  },
  emporo: {
    general: "a9-companion-emporo-general-work-summary",
    deposit: "a9-companion-emporo-deposit-work-summary",
    stage1: "a9-companion-emporo-stage1-work-summary",
    stage2: "a9-companion-emporo-stage2-work-summary",
    final: "a9-companion-emporo-final-work-summary",
  },
};

/** Real private Drive companion files, if later pinned. Empty until verified IDs exist. */
export const A9_COMPANION_DRIVE_FILES: Partial<Record<InvoiceBusiness, Partial<Record<InvoiceKind, {
  fileId: string;
  parentFolderId: string;
}>>>> = {};

const DRIVE_FILE_ID = /^[A-Za-z0-9_-]{25,}$/;

export function isSyntheticCompanionId(value: string): boolean {
  return /^a9-companion-/i.test(value.trim());
}

export function isRealDriveFileId(value: string): boolean {
  const id = value.trim();
  return DRIVE_FILE_ID.test(id) && !isSyntheticCompanionId(id);
}

export function companionGeneratorId(business: InvoiceBusiness, kind: InvoiceKind): string {
  return A9_COMPANION_SOURCES[business][kind];
}

export function companionFilename(business: InvoiceBusiness, kind: InvoiceKind): string {
  return `${business}-${kind}-Work-Summary.pdf`;
}

export function resolveA9CompanionSource(
  business: InvoiceBusiness,
  kind: InvoiceKind,
  local?: { bytes: Uint8Array; sha256?: string; filename?: string },
): A9CompanionSource {
  const trusted = resolveA9TrustedCopy({ business, kind });
  const drive = A9_COMPANION_DRIVE_FILES[business]?.[kind];
  if (drive) {
    assertDriveCompanionFile(drive.fileId, trusted.docId, drive.parentFolderId);
    return {
      sourceKind: "drive_file",
      sourceId: drive.fileId,
      fileId: drive.fileId,
      parentFolderId: drive.parentFolderId,
      business,
      kind,
      role: "work-summary",
    };
  }
  const generatorId = companionGeneratorId(business, kind);
  assertIndependentCompanionSource(generatorId, trusted.docId);
  const bytes = local?.bytes ?? new Uint8Array();
  const sha256 = local?.sha256 ?? (bytes.byteLength ? sha256PdfBytes(bytes) : "");
  if (local && sha256 && bytes.byteLength && sha256PdfBytes(bytes) !== sha256) {
    throw new Error("Local companion generator SHA-256 does not match the supplied bytes.");
  }
  return {
    sourceKind: "local_generator",
    sourceId: generatorId,
    generatorId,
    filename: local?.filename ?? companionFilename(business, kind),
    bytes,
    sha256,
    business,
    kind,
    role: "work-summary",
  };
}

export function assertDriveCompanionFile(fileId: string, taxInvoiceDocId: string, parentFolderId: string): void {
  const id = fileId.trim();
  if (!isRealDriveFileId(id)) {
    throw new Error("Companion Drive file ID is not a real private Google Drive file ID.");
  }
  assertIndependentCompanionSource(id, taxInvoiceDocId);
  if (parentFolderId.trim() !== A8_ISOLATED_FOLDER_ID) {
    throw new Error("Companion Drive file must stay inside the authorized private folder.");
  }
}

export function assertIndependentCompanionSource(companionSource: string, taxInvoiceDocId: string): void {
  const source = companionSource.trim();
  const invoiceId = taxInvoiceDocId.trim();
  if (!source) throw new Error("An independent companion PDF source is required.");
  if (source === invoiceId) {
    throw new Error("Companion PDF source cannot be the Tax Invoice document.");
  }
  if (a9CopyIdSet().has(source) || originalInvoiceTemplateIdSet().has(source) || source === FENCE_TEMPLATE_ID) {
    throw new Error("Companion PDF source cannot be a Tax Invoice document.");
  }
  if (protectedFolderIdSet().has(source)) {
    throw new Error("Companion PDF source cannot be a protected folder.");
  }
}

export function companionSourceIdSet(): ReadonlySet<string> {
  return new Set(
    BUSINESSES.flatMap((business) => KINDS.map((kind) => A9_COMPANION_SOURCES[business][kind])),
  );
}

export function assertLocalCompanionDistinct(input: {
  taxInvoicePdf: Uint8Array;
  companionPdf: Uint8Array;
  taxSha256: string;
  companionSha256: string;
}): void {
  if (input.taxSha256 === input.companionSha256) {
    throw new Error("Tax Invoice and companion PDF hashes must be distinct.");
  }
  if (Buffer.from(input.taxInvoicePdf).equals(Buffer.from(input.companionPdf))) {
    throw new Error("Companion PDF content cannot equal Tax Invoice content.");
  }
}
