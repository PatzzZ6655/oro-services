import type { Query } from "@/lib/jobs/queries";
import { sha256PdfBytes } from "@/lib/platform/invoices/native-v4-exported-pdf";
import { DEFAULT_ORG_ID } from "@/lib/platform/outbox/types";

export type DurableAttachmentKind = "tax_invoice" | "companion";

export type DurableAttachmentRecord = {
  storeKey: string;
  kind: DurableAttachmentKind;
  filename: string;
  contentType: "application/pdf";
  content: Buffer;
  byteSize: number;
  sha256: string;
};

export type DurableAttachmentStore = {
  put(record: DurableAttachmentRecord & { orgId?: string; business: string }): Promise<void>;
  get(input: { orgId?: string; business: string; storeKey: string; kind: DurableAttachmentKind }): Promise<DurableAttachmentRecord | null>;
};

function verifyRecord(record: DurableAttachmentRecord): { ok: true } | { ok: false; reason: string } {
  if (record.content.byteLength !== record.byteSize) return { ok: false, reason: "attachment_size_mismatch" };
  if (sha256PdfBytes(record.content) !== record.sha256) return { ok: false, reason: "attachment_hash_mismatch" };
  return { ok: true };
}

export function createMemoryDurableAttachmentStore(): DurableAttachmentStore {
  const rows = new Map<string, DurableAttachmentRecord & { orgId: string; business: string }>();
  const keyOf = (orgId: string, business: string, storeKey: string, kind: string) => `${orgId}:${business}:${storeKey}:${kind}`;
  return {
    async put(record) {
      const verified = verifyRecord(record);
      if (!verified.ok) throw new Error(verified.reason);
      const orgId = (record.orgId ?? DEFAULT_ORG_ID).trim() || DEFAULT_ORG_ID;
      rows.set(keyOf(orgId, record.business, record.storeKey, record.kind), {
        ...record,
        orgId,
        content: Buffer.from(record.content),
      });
    },
    async get(input) {
      const orgId = (input.orgId ?? DEFAULT_ORG_ID).trim() || DEFAULT_ORG_ID;
      const found = rows.get(keyOf(orgId, input.business, input.storeKey, input.kind));
      if (!found) return null;
      const verified = verifyRecord(found);
      if (!verified.ok) throw new Error(verified.reason);
      return { ...found, content: Buffer.from(found.content) };
    },
  };
}

export function createPostgresDurableAttachmentStore(query: Query): DurableAttachmentStore {
  return {
    async put(record) {
      const verified = verifyRecord(record);
      if (!verified.ok) throw new Error(verified.reason);
      const orgId = (record.orgId ?? DEFAULT_ORG_ID).trim() || DEFAULT_ORG_ID;
      await query(
        `INSERT INTO platform.invoice_send_attachment (
           org_id, business, store_key, kind, filename, content_type, content, byte_size, sha256
         ) VALUES ($1, $2, $3, $4, $5, 'application/pdf', $6, $7, $8)
         ON CONFLICT (org_id, business, store_key, kind) DO UPDATE
           SET filename = EXCLUDED.filename,
               content = EXCLUDED.content,
               byte_size = EXCLUDED.byte_size,
               sha256 = EXCLUDED.sha256`,
        [orgId, record.business, record.storeKey, record.kind, record.filename, record.content, record.byteSize, record.sha256],
      );
    },
    async get(input) {
      const orgId = (input.orgId ?? DEFAULT_ORG_ID).trim() || DEFAULT_ORG_ID;
      const rows = await query<{
        store_key: string;
        kind: DurableAttachmentKind;
        filename: string;
        content: Buffer | Uint8Array;
        byte_size: number;
        sha256: string;
      }>(
        `SELECT store_key, kind, filename, content, byte_size, sha256
           FROM platform.invoice_send_attachment
          WHERE org_id = $1 AND business = $2 AND store_key = $3 AND kind = $4`,
        [orgId, input.business, input.storeKey, input.kind],
      );
      const row = rows[0];
      if (!row) return null;
      const content = Buffer.from(row.content);
      const record: DurableAttachmentRecord = {
        storeKey: row.store_key,
        kind: row.kind,
        filename: row.filename,
        contentType: "application/pdf",
        content,
        byteSize: Number(row.byte_size),
        sha256: row.sha256,
      };
      const verified = verifyRecord(record);
      if (!verified.ok) throw new Error(verified.reason);
      return record;
    },
  };
}

export async function readVerifiedDualAttachments(input: {
  store: DurableAttachmentStore;
  orgId?: string;
  business: string;
  storeKey: string;
  taxSha256: string;
  companionSha256: string;
}): Promise<{ ok: true; tax: DurableAttachmentRecord; companion: DurableAttachmentRecord } | { ok: false; reason: string }> {
  try {
    const tax = await input.store.get({ ...input, kind: "tax_invoice" });
    const companion = await input.store.get({ ...input, kind: "companion" });
    if (!tax || !companion) return { ok: false, reason: "attachment_missing" };
    if (tax.sha256 !== input.taxSha256 || companion.sha256 !== input.companionSha256) {
      return { ok: false, reason: "attachment_hash_mismatch" };
    }
    if (tax.sha256 === companion.sha256) return { ok: false, reason: "attachment_hash_mismatch" };
    return { ok: true, tax, companion };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "attachment_hash_mismatch";
    return { ok: false, reason };
  }
}
