import {
  FENCE_TEMPLATE_ID,
  originalInvoiceTemplateIdSet,
  protectedFolderIdSet,
} from "@/lib/platform/invoices/native-v4-ids";
import {
  A9_ISOLATED_FOLDER_ID,
  lookupA9TrustedCopyByDocId,
  resolveA9TrustedCopy,
  type A9TrustedCopy,
} from "@/lib/platform/invoices/a9-v4-copy-registry";
import { extractA9DocsText } from "@/lib/platform/invoices/a9-document-content";
import {
  assertDriveCompanionFile,
  assertIndependentCompanionSource,
  isSyntheticCompanionId,
  resolveA9CompanionSource,
  type A9LocalGeneratorCompanionSource,
} from "@/lib/platform/invoices/a9-companion-source";
import type {
  IsolatedLiveRevisionReader,
  IsolatedLiveRevisionSnapshot,
} from "@/lib/platform/invoices/native-v4-export-registry";
import type { InvoiceBusiness, InvoiceKind } from "@/lib/platform/invoices/tokens";

export type A9DriveFetch = (input: string, init?: RequestInit) => Promise<Response>;

export const A9_NATIVE_DOC_MIME = "application/vnd.google-apps.document";

export type A9LiveDocMetadata = {
  docId: string;
  parentFolderId: string;
  parents: readonly string[];
  shared: boolean;
  revisionId: string;
  version: string;
  modifiedTime: string;
  mimeType: string;
  documentText: string;
  business: InvoiceBusiness;
  kind: InvoiceKind;
};

export type A9ReadOnlyDocsAdapter = {
  readonly capability: "read-only";
  readMetadata(input: { business: InvoiceBusiness; kind: InvoiceKind }): Promise<A9LiveDocMetadata>;
  listRevisions(input: { business: InvoiceBusiness; kind: InvoiceKind }): Promise<readonly string[]>;
  exportPdf(input: { business: InvoiceBusiness; kind: InvoiceKind }): Promise<Uint8Array>;
  exportCompanionPdf(input: {
    business: InvoiceBusiness;
    kind: InvoiceKind;
    companionSource: string;
  }): Promise<Uint8Array>;
};

const DRIVE_FILES = "https://www.googleapis.com/drive/v3/files";
const DOCS_DOCUMENTS = "https://docs.googleapis.com/v1/documents";
/** Native Google Docs files.get does not populate headRevisionId. */
const DRIVE_METADATA_FIELDS = "id,parents,shared,mimeType,version,modifiedTime";
const DOCS_FIELDS = "documentId,revisionId,title,body";
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function driveUrl(docId: string, suffix = ""): string {
  return `${DRIVE_FILES}/${encodeURIComponent(docId)}${suffix}`;
}

function docsUrl(docId: string): string {
  return `${DOCS_DOCUMENTS}/${encodeURIComponent(docId)}?fields=${encodeURIComponent(DOCS_FIELDS)}`;
}

function assertReadOnlyMethod(method: string | undefined): void {
  const verb = (method ?? "GET").toUpperCase();
  if (WRITE_METHODS.has(verb) || verb !== "GET") {
    throw new Error("A9 Docs adapter is read-only.");
  }
}

function rejectForbiddenId(docId: string): void {
  const id = docId.trim();
  if (!id) throw new Error("A registered isolated copy is required.");
  if (originalInvoiceTemplateIdSet().has(id) || id === FENCE_TEMPLATE_ID) {
    throw new Error("Original invoice templates are read-only and cannot be used as V4 copies.");
  }
  if (protectedFolderIdSet().has(id) || id === A9_ISOLATED_FOLDER_ID) {
    throw new Error("Protected folders cannot be used as V4 copies.");
  }
}

export function assertA9LiveIsolation(metadata: {
  docId: string;
  parents: readonly string[];
  shared: boolean;
  revisionId: string;
  mimeType: string;
}): void {
  rejectForbiddenId(metadata.docId);
  const trusted = lookupA9TrustedCopyByDocId(metadata.docId);
  if (!trusted) {
    throw new Error("Live document is not one of the 10 isolated V4 copies.");
  }
  if (metadata.parents.length !== 1 || metadata.parents[0] !== A9_ISOLATED_FOLDER_ID) {
    throw new Error("Live document parent folder is not the private isolated folder.");
  }
  if (protectedFolderIdSet().has(metadata.parents[0] ?? "")) {
    throw new Error("Protected folders cannot parent a V4 copy.");
  }
  if (metadata.shared !== false) {
    throw new Error("Live isolated copies must remain unshared.");
  }
  if (metadata.mimeType !== A9_NATIVE_DOC_MIME) {
    throw new Error("Live isolated copies must be native Google Docs.");
  }
  if (!metadata.revisionId.trim()) {
    throw new Error("A live Docs revision ID is required.");
  }
}

async function googleGet(
  fetchImpl: A9DriveFetch,
  accessToken: string,
  url: string,
): Promise<Response> {
  assertReadOnlyMethod("GET");
  const token = accessToken.trim();
  if (!token) throw new Error("A read-only Drive access token is required.");
  return fetchImpl(url, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}` },
  });
}

function parseParents(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

function asPdf(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength < 5 || bytes[0] !== 0x25 || bytes[1] !== 0x50 || bytes[2] !== 0x44 || bytes[3] !== 0x46) {
    throw new Error("Live document PDF export did not return PDF bytes.");
  }
  return bytes;
}

/**
 * Real read-only Google Drive/Docs adapter. Native Docs revision comes from
 * documents.get revisionId. Drive files.get supplies version, modifiedTime,
 * parents, shared, and mimeType. There is no write, edit, copy, or share.
 */
export function createA9ReadOnlyDocsAdapter(input: {
  accessToken: string;
  fetchImpl?: A9DriveFetch;
  localCompanions?: Partial<Record<InvoiceBusiness, Partial<Record<InvoiceKind, Uint8Array>>>>;
}): A9ReadOnlyDocsAdapter {
  const fetchImpl = input.fetchImpl ?? fetch;
  const accessToken = input.accessToken;
  const localCompanions = input.localCompanions ?? {};

  async function loadTrusted(request: { business: InvoiceBusiness; kind: InvoiceKind } & Record<string, unknown>): Promise<A9TrustedCopy> {
    return resolveA9TrustedCopy(request);
  }

  async function readMetadata(request: { business: InvoiceBusiness; kind: InvoiceKind } & Record<string, unknown>): Promise<A9LiveDocMetadata> {
    const trusted = await loadTrusted(request);
    rejectForbiddenId(trusted.docId);
    const driveResponse = await googleGet(
      fetchImpl,
      accessToken,
      `${driveUrl(trusted.docId)}?fields=${encodeURIComponent(DRIVE_METADATA_FIELDS)}&supportsAllDrives=true`,
    );
    if (!driveResponse.ok) throw new Error("Live document metadata could not be read.");
    const drive = await driveResponse.json() as {
      id?: unknown;
      parents?: unknown;
      shared?: unknown;
      mimeType?: unknown;
      version?: unknown;
      modifiedTime?: unknown;
      headRevisionId?: unknown;
    };
    const docsResponse = await googleGet(fetchImpl, accessToken, docsUrl(trusted.docId));
    if (!docsResponse.ok) throw new Error("Live Docs revision could not be read.");
    const docs = await docsResponse.json() as {
      documentId?: unknown;
      revisionId?: unknown;
      body?: unknown;
    };
    const docId = typeof drive.id === "string" ? drive.id : "";
    const parents = parseParents(drive.parents);
    const mimeType = typeof drive.mimeType === "string" ? drive.mimeType : "";
    const version = drive.version == null ? "" : String(drive.version).trim();
    const modifiedTime = typeof drive.modifiedTime === "string" ? drive.modifiedTime.trim() : "";
    const revisionId = typeof docs.revisionId === "string" ? docs.revisionId.trim() : "";
    const documentId = typeof docs.documentId === "string" ? docs.documentId : "";
    if (docId !== trusted.docId || (documentId && documentId !== trusted.docId)) {
      throw new Error("Live document identity does not match the trusted registry.");
    }
    if (drive.shared !== false) {
      throw new Error("Live isolated copies must remain unshared.");
    }
    if (!version || !modifiedTime) {
      throw new Error("Live Drive version and modifiedTime are required.");
    }
    assertA9LiveIsolation({ docId, parents, shared: false, revisionId, mimeType });
    return {
      docId,
      parentFolderId: parents[0] ?? "",
      parents,
      shared: false,
      revisionId,
      version,
      modifiedTime,
      mimeType,
      documentText: extractA9DocsText(docs),
      business: trusted.business,
      kind: trusted.kind,
    };
  }

  async function exportBytes(request: { business: InvoiceBusiness; kind: InvoiceKind } & Record<string, unknown>): Promise<Uint8Array> {
    const trusted = await loadTrusted(request);
    const url = `${driveUrl(trusted.docId, "/export")}?mimeType=${encodeURIComponent("application/pdf")}`;
    const response = await googleGet(fetchImpl, accessToken, url);
    if (!response.ok) throw new Error("Live document PDF export failed.");
    return asPdf(new Uint8Array(await response.arrayBuffer()));
  }

  async function exportCompanionBytes(request: {
    business: InvoiceBusiness;
    kind: InvoiceKind;
    companionSource: string;
  } & Record<string, unknown>): Promise<Uint8Array> {
    const trusted = await loadTrusted({ business: request.business, kind: request.kind });
    const localBytes = localCompanions[trusted.business]?.[trusted.kind];
    const expected = resolveA9CompanionSource(
      trusted.business,
      trusted.kind,
      localBytes ? { bytes: localBytes } : undefined,
    );
    const companionSource = request.companionSource.trim();
    assertIndependentCompanionSource(companionSource, trusted.docId);
    if (companionSource !== expected.sourceId) {
      throw new Error("Companion PDF source is not the registered independent Work Summary source.");
    }
    if (expected.sourceKind === "local_generator") {
      if (isSyntheticCompanionId(companionSource) === false && companionSource !== expected.generatorId) {
        throw new Error("Companion PDF source is not the registered independent Work Summary source.");
      }
      const local = expected as A9LocalGeneratorCompanionSource;
      if (!local.bytes.byteLength) {
        throw new Error("Local companion generator bytes are required.");
      }
      return asPdf(local.bytes);
    }
    if (isSyntheticCompanionId(expected.fileId) || isSyntheticCompanionId(companionSource)) {
      throw new Error("Synthetic companion IDs cannot be read from Google Drive.");
    }
    assertDriveCompanionFile(expected.fileId, trusted.docId, expected.parentFolderId);
    const metadataResponse = await googleGet(
      fetchImpl,
      accessToken,
      `${driveUrl(expected.fileId)}?fields=${encodeURIComponent("id,parents,shared,mimeType")}&supportsAllDrives=true`,
    );
    if (!metadataResponse.ok) throw new Error("Independent companion PDF metadata could not be read.");
    const metadata = await metadataResponse.json() as { id?: unknown; parents?: unknown; shared?: unknown };
    const parents = parseParents(metadata.parents);
    if (metadata.id !== expected.fileId || metadata.shared !== false || parents.length !== 1 || parents[0] !== expected.parentFolderId) {
      throw new Error("Companion Drive file is not an unshared file in the authorized private folder.");
    }
    const url = `${driveUrl(expected.fileId)}?alt=media&supportsAllDrives=true`;
    const response = await googleGet(fetchImpl, accessToken, url);
    if (!response.ok) throw new Error("Independent companion PDF could not be read.");
    return asPdf(new Uint8Array(await response.arrayBuffer()));
  }

  return {
    capability: "read-only",
    readMetadata,
    async listRevisions(request) {
      const metadata = await readMetadata(request as { business: InvoiceBusiness; kind: InvoiceKind } & Record<string, unknown>);
      return metadata.revisionId ? [metadata.revisionId] : [];
    },
    exportPdf(request) {
      return exportBytes(request as { business: InvoiceBusiness; kind: InvoiceKind } & Record<string, unknown>);
    },
    exportCompanionPdf(request) {
      return exportCompanionBytes(request as {
        business: InvoiceBusiness;
        kind: InvoiceKind;
        companionSource: string;
      } & Record<string, unknown>);
    },
  };
}

export function snapshotFromA9Metadata(metadata: A9LiveDocMetadata): IsolatedLiveRevisionSnapshot {
  return {
    docId: metadata.docId,
    revisionId: metadata.revisionId,
    parentFolderId: metadata.parentFolderId,
    business: metadata.business,
    kind: metadata.kind,
  };
}

export function a9MetadataFingerprint(metadata: A9LiveDocMetadata): string {
  return [
    metadata.revisionId,
    metadata.version,
    metadata.modifiedTime,
    metadata.parents.join(","),
    String(metadata.shared),
    metadata.mimeType,
  ].join("|");
}

/** Sync A8 reader backed by snapshots already verified by the live adapter. */
export function createA9CachedLiveRevisionReader(
  snapshots: readonly IsolatedLiveRevisionSnapshot[],
): IsolatedLiveRevisionReader {
  const byId = new Map(snapshots.map((row) => [row.docId, row]));
  return {
    read(docId: string) {
      return byId.get(docId.trim()) ?? null;
    },
  };
}
