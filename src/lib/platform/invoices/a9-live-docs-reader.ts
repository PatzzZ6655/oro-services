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
import type {
  IsolatedLiveRevisionReader,
  IsolatedLiveRevisionSnapshot,
} from "@/lib/platform/invoices/native-v4-export-registry";
import type { InvoiceBusiness, InvoiceKind } from "@/lib/platform/invoices/tokens";

export type A9DriveFetch = (input: string, init?: RequestInit) => Promise<Response>;

export type A9LiveDocMetadata = {
  docId: string;
  parentFolderId: string;
  parents: readonly string[];
  shared: boolean;
  headRevisionId: string;
  mimeType: string;
  business: InvoiceBusiness;
  kind: InvoiceKind;
};

export type A9ReadOnlyDocsAdapter = {
  readonly capability: "read-only";
  readMetadata(input: { business: InvoiceBusiness; kind: InvoiceKind }): Promise<A9LiveDocMetadata>;
  listRevisions(input: { business: InvoiceBusiness; kind: InvoiceKind }): Promise<readonly string[]>;
  exportPdf(input: { business: InvoiceBusiness; kind: InvoiceKind }): Promise<Uint8Array>;
};

const DRIVE_FILES = "https://www.googleapis.com/drive/v3/files";
const METADATA_FIELDS = "id,parents,shared,headRevisionId,mimeType";
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function driveUrl(docId: string, suffix = ""): string {
  return `${DRIVE_FILES}/${encodeURIComponent(docId)}${suffix}`;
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
  headRevisionId: string;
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
  if (!metadata.headRevisionId.trim()) {
    throw new Error("A live revision ID is required.");
  }
}

async function driveGet(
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

/**
 * Real read-only Google Drive/Docs adapter. Metadata, revisions, and PDF
 * export only. There is no write, edit, copy, or share capability.
 */
export function createA9ReadOnlyDocsAdapter(input: {
  accessToken: string;
  fetchImpl?: A9DriveFetch;
}): A9ReadOnlyDocsAdapter {
  const fetchImpl = input.fetchImpl ?? fetch;
  const accessToken = input.accessToken;

  async function loadTrusted(request: { business: InvoiceBusiness; kind: InvoiceKind } & Record<string, unknown>): Promise<A9TrustedCopy> {
    return resolveA9TrustedCopy(request);
  }

  async function readMetadata(request: { business: InvoiceBusiness; kind: InvoiceKind } & Record<string, unknown>): Promise<A9LiveDocMetadata> {
    const trusted = await loadTrusted(request);
    rejectForbiddenId(trusted.docId);
    const url = `${driveUrl(trusted.docId)}?fields=${encodeURIComponent(METADATA_FIELDS)}&supportsAllDrives=true`;
    const response = await driveGet(fetchImpl, accessToken, url);
    if (!response.ok) throw new Error("Live document metadata could not be read.");
    const json = await response.json() as {
      id?: unknown;
      parents?: unknown;
      shared?: unknown;
      headRevisionId?: unknown;
      mimeType?: unknown;
    };
    const docId = typeof json.id === "string" ? json.id : "";
    const parents = parseParents(json.parents);
    const headRevisionId = typeof json.headRevisionId === "string" ? json.headRevisionId.trim() : "";
    const mimeType = typeof json.mimeType === "string" ? json.mimeType : "";
    if (docId !== trusted.docId) throw new Error("Live document identity does not match the trusted registry.");
    if (json.shared !== false) {
      throw new Error("Live isolated copies must remain unshared.");
    }
    assertA9LiveIsolation({ docId, parents, shared: false, headRevisionId });
    return {
      docId,
      parentFolderId: parents[0] ?? "",
      parents,
      shared: false,
      headRevisionId,
      mimeType,
      business: trusted.business,
      kind: trusted.kind,
    };
  }

  return {
    capability: "read-only",
    readMetadata,
    async listRevisions(request) {
      const trusted = await loadTrusted(request as { business: InvoiceBusiness; kind: InvoiceKind } & Record<string, unknown>);
      const url = `${driveUrl(trusted.docId, "/revisions")}?fields=${encodeURIComponent("revisions(id)")}&supportsAllDrives=true`;
      const response = await driveGet(fetchImpl, accessToken, url);
      if (!response.ok) throw new Error("Live document revisions could not be read.");
      const json = await response.json() as { revisions?: Array<{ id?: unknown }> };
      return (json.revisions ?? [])
        .map((row) => (typeof row.id === "string" ? row.id.trim() : ""))
        .filter(Boolean);
    },
    async exportPdf(request) {
      const trusted = await loadTrusted(request as { business: InvoiceBusiness; kind: InvoiceKind } & Record<string, unknown>);
      const url = `${driveUrl(trusted.docId, "/export")}?mimeType=${encodeURIComponent("application/pdf")}`;
      const response = await driveGet(fetchImpl, accessToken, url);
      if (!response.ok) throw new Error("Live document PDF export failed.");
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength < 5 || bytes[0] !== 0x25 || bytes[1] !== 0x50 || bytes[2] !== 0x44 || bytes[3] !== 0x46) {
        throw new Error("Live document PDF export did not return PDF bytes.");
      }
      return bytes;
    },
  };
}

export function snapshotFromA9Metadata(metadata: A9LiveDocMetadata): IsolatedLiveRevisionSnapshot {
  return {
    docId: metadata.docId,
    revisionId: metadata.headRevisionId,
    parentFolderId: metadata.parentFolderId,
    business: metadata.business,
    kind: metadata.kind,
  };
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
