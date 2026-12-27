import {
  A8_ISOLATED_FOLDER_ID,
  nativeV4MappedCopyIds,
  type NativeV4WriteGate,
} from "@/lib/platform/invoices/native-v4-ids";
import type { InvoiceBusiness, InvoiceKind } from "@/lib/platform/invoices/tokens";

export type TrustedIsolatedExportRecord = {
  docId: string;
  revisionId: string;
  business: InvoiceBusiness;
  kind: InvoiceKind;
  parentFolderId: string;
  invoiceNumber: string;
  amountExGst: string;
  gstAmount: string;
  totalIncGst: string;
  taxInvoiceSha256: string;
  companionSha256: string;
};

export type TrustedIsolatedExportRegistry = {
  get(docId: string): TrustedIsolatedExportRecord | null;
  list(): readonly TrustedIsolatedExportRecord[];
};

export type IsolatedLiveRevisionSnapshot = {
  docId: string;
  revisionId: string;
  parentFolderId: string;
  business: InvoiceBusiness;
  kind: InvoiceKind;
};

export type IsolatedLiveRevisionReader = {
  read(docId: string): IsolatedLiveRevisionSnapshot | null;
};

export function createTrustedIsolatedExportRegistry(
  records: readonly TrustedIsolatedExportRecord[],
): TrustedIsolatedExportRegistry {
  const byId = new Map<string, TrustedIsolatedExportRecord>();
  for (const record of records) {
    const docId = record.docId.trim();
    if (!docId || byId.has(docId)) {
      throw new Error("Trusted export registry requires unique registered copy IDs.");
    }
    byId.set(docId, { ...record, docId });
  }
  return {
    get(docId: string) {
      return byId.get(docId.trim()) ?? null;
    },
    list() {
      return [...byId.values()];
    },
  };
}

export function assertTrustedIsolatedExportRegistry(
  registry: TrustedIsolatedExportRegistry,
  gate: NativeV4WriteGate,
): void {
  const mapped = nativeV4MappedCopyIds(gate.mapping);
  if (mapped.length !== 10 || new Set(mapped).size !== 10) {
    throw new Error("Trusted export registry requires the approved 10 test copy IDs.");
  }
  if (gate.isolatedFolderId !== A8_ISOLATED_FOLDER_ID) {
    throw new Error("Trusted export registry requires the registered private isolated folder.");
  }
  const registered = registry.list();
  if (registered.length !== 10) {
    throw new Error("Trusted export registry must contain the exact 10 registered isolated copies.");
  }
  for (const copyId of mapped) {
    const record = registry.get(copyId);
    if (!record) throw new Error("Trusted export registry is missing a registered isolated copy.");
    if (record.parentFolderId !== A8_ISOLATED_FOLDER_ID) {
      throw new Error("Trusted export registry copy is not in the private isolated folder.");
    }
  }
}

export function readTrustedLiveRevision(
  reader: IsolatedLiveRevisionReader,
  input: {
    docId: string;
    business: InvoiceBusiness;
    kind: InvoiceKind;
    liveRevisionId: string;
  },
): IsolatedLiveRevisionSnapshot {
  const liveRevisionId = input.liveRevisionId.trim();
  if (!liveRevisionId) throw new Error("A live revision ID is required.");
  const snapshot = reader.read(input.docId);
  if (!snapshot) throw new Error("Live revision reader could not verify the registered copy.");
  if (snapshot.docId !== input.docId) throw new Error("Live revision reader returned the wrong copy.");
  if (snapshot.parentFolderId !== A8_ISOLATED_FOLDER_ID) {
    throw new Error("Live revision parent folder is not the private isolated folder.");
  }
  if (snapshot.business !== input.business || snapshot.kind !== input.kind) {
    throw new Error("Live revision brand or kind does not match the registered copy.");
  }
  if (snapshot.revisionId !== liveRevisionId) {
    throw new Error("Live revision does not match the supplied liveRevisionId.");
  }
  return snapshot;
}
