import type { Query } from "@/lib/jobs/queries";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import { DEFAULT_ORG_ID } from "@/lib/platform/outbox/types";
import { invoiceBaseFamilyKey, invoiceFamilyKey } from "@/lib/platform/gmail-production/family-key";
import { detectStage1SchemaReady } from "@/lib/platform/gmail-production/schema-ready";

export const FAMILY_BARRIER_BLOCKING_STATES = [
  "claimed",
  "in_flight",
  "sent",
  "legacy_sent",
  "unknown",
  "accepted_unverified",
  "stranded",
  "post_send_db_failed",
  "canceled",
] as const;

export type FamilyBarrierState = (typeof FAMILY_BARRIER_BLOCKING_STATES)[number];
export type FamilyBarrierPath = "legacy_smtp" | "gmail_api_https";

export type FamilyBarrierRow = {
  orgId: string;
  business: string;
  familyKey: string;
  baseFamilyKey: string;
  invoiceId: string;
  invoiceNumber: string;
  revisionKey: string;
  state: FamilyBarrierState;
  path: FamilyBarrierPath;
  claimToken: string;
  claimedAt: string;
  outboxId: string | null;
  lastError: string;
};

const SELECT_RELATED_SQL = `
SELECT org_id, business, family_key, base_family_key, invoice_id, invoice_number, revision_key,
       state, path, claim_token, claimed_at, outbox_id::text AS outbox_id, last_error
  FROM platform.invoice_send_family_barrier
 WHERE org_id = $1
   AND business = $2
   AND base_family_key = $3
 FOR UPDATE
`.trim();

const INSERT_BARRIER_SQL = `
INSERT INTO platform.invoice_send_family_barrier (
  org_id, business, family_key, base_family_key, invoice_id, invoice_number, revision_key,
  state, path, claim_token, claimed_at, outbox_id, last_error, updated_at
) VALUES ($1, $2, $3, $4, $5, $6, $7, 'claimed', $8, $9, $10, $11::uuid, '', $10)
RETURNING org_id, business, family_key, base_family_key, invoice_id, invoice_number, revision_key,
          state, path, claim_token, claimed_at, outbox_id::text AS outbox_id, last_error
`.trim();

const UPDATE_STATE_SQL = `
UPDATE platform.invoice_send_family_barrier
   SET state = $4,
       last_error = $5,
       outbox_id = COALESCE($6::uuid, outbox_id),
       updated_at = $7
 WHERE org_id = $1
   AND business = $2
   AND family_key = $3
   AND claim_token = $8
RETURNING org_id, business, family_key, base_family_key, invoice_id, invoice_number, revision_key,
          state, path, claim_token, claimed_at, outbox_id::text AS outbox_id, last_error
`.trim();

const INSERT_LEDGER_SQL = `
INSERT INTO platform.invoice_gmail_send_attempt_ledger (
  org_id, business, family_key, outbox_id, claim_token, attempt_no, path
) VALUES ($1, $2, $3, $4::uuid, $5, $6, $7)
`.trim();

const COUNT_LEDGER_SQL = `
SELECT COUNT(*)::int AS attempts
  FROM platform.invoice_gmail_send_attempt_ledger
 WHERE org_id = $1 AND business = $2 AND family_key = $3
`.trim();

function asRow(row: {
  org_id: string;
  business: string;
  family_key: string;
  base_family_key: string;
  invoice_id: string;
  invoice_number: string;
  revision_key: string;
  state: string;
  path: string;
  claim_token: string;
  claimed_at: string | Date;
  outbox_id: string | null;
  last_error: string;
}): FamilyBarrierRow {
  return {
    orgId: row.org_id,
    business: row.business,
    familyKey: row.family_key,
    baseFamilyKey: row.base_family_key,
    invoiceId: row.invoice_id,
    invoiceNumber: row.invoice_number,
    revisionKey: row.revision_key,
    state: row.state as FamilyBarrierState,
    path: row.path as FamilyBarrierPath,
    claimToken: row.claim_token,
    claimedAt: row.claimed_at instanceof Date ? row.claimed_at.toISOString() : String(row.claimed_at),
    outboxId: row.outbox_id,
    lastError: row.last_error,
  };
}

function relatedBlocks(
  existing: FamilyBarrierRow,
  familyKey: string,
  revisionKey: string,
  revisionAuthorized: boolean,
): string | null {
  if (existing.familyKey === familyKey) return `family_${existing.state}`;
  const unresolved = existing.state !== "sent" && existing.state !== "legacy_sent";
  if (unresolved) return `family_${existing.state}`;
  if (!revisionKey) return `family_${existing.state}`;
  if (revisionKey && !revisionAuthorized) return "revision_authorization_required";
  return null;
}

export async function claimInvoiceFamilyBarrier(input: {
  query: Query;
  orgId?: string;
  business: string;
  invoiceId: string;
  invoiceNumber: string;
  revisionKey?: string;
  rootInvoiceId?: string;
  parentInvoiceId?: string;
  revisionAuthorized?: boolean;
  path: FamilyBarrierPath;
  outboxId?: string | null;
  now?: Date;
}): Promise<{ ok: true; row: FamilyBarrierRow } | { ok: false; reason: string; row: FamilyBarrierRow | null }> {
  if (!(await detectStage1SchemaReady(input.query))) {
    return { ok: false, reason: "schema_068_required", row: null };
  }
  const orgId = (input.orgId ?? DEFAULT_ORG_ID).trim() || DEFAULT_ORG_ID;
  const revisionKey = (input.revisionKey ?? "").trim();
  const familyKey = invoiceFamilyKey({
    orgId,
    business: input.business,
    invoiceId: input.invoiceId,
    invoiceNumber: input.invoiceNumber,
    revisionKey,
    rootInvoiceId: input.rootInvoiceId,
    parentInvoiceId: input.parentInvoiceId,
  });
  const baseFamilyKey = invoiceBaseFamilyKey({
    orgId,
    business: input.business,
    invoiceId: input.invoiceId,
    invoiceNumber: input.invoiceNumber,
    rootInvoiceId: input.rootInvoiceId,
    parentInvoiceId: input.parentInvoiceId,
  });
  const now = input.now ?? new Date();
  const claimToken = crypto.randomUUID();
  try {
    const row = await runQueryTransaction(input.query, async (tx) => {
      await tx("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [baseFamilyKey]);
      const related = await tx<Parameters<typeof asRow>[0]>(SELECT_RELATED_SQL, [orgId, input.business, baseFamilyKey]);
      for (const item of related) {
        const blocked = relatedBlocks(asRow(item), familyKey, revisionKey, input.revisionAuthorized === true);
        if (blocked) throw Object.assign(new Error(blocked), { row: asRow(item) });
      }
      const inserted = await tx<Parameters<typeof asRow>[0]>(INSERT_BARRIER_SQL, [
        orgId,
        input.business,
        familyKey,
        baseFamilyKey,
        input.invoiceId,
        input.invoiceNumber,
        revisionKey,
        input.path,
        claimToken,
        now.toISOString(),
        input.outboxId ?? null,
      ]);
      if (!inserted[0]) throw new Error("family_claim_conflict");
      const counted = await tx<{ attempts: number }>(COUNT_LEDGER_SQL, [orgId, input.business, familyKey]);
      await tx(INSERT_LEDGER_SQL, [
        orgId,
        input.business,
        familyKey,
        input.outboxId ?? null,
        claimToken,
        (counted[0]?.attempts ?? 0) + 1,
        input.path,
      ]);
      return asRow(inserted[0]);
    });
    return { ok: true, row };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "family_claim_conflict";
    const row = error && typeof error === "object" && "row" in error ? (error as { row: FamilyBarrierRow }).row : null;
    return { ok: false, reason, row };
  }
}

export async function transitionInvoiceFamilyBarrier(input: {
  query: Query;
  orgId?: string;
  business: string;
  familyKey: string;
  claimToken: string;
  state: FamilyBarrierState;
  lastError?: string;
  outboxId?: string | null;
  now?: Date;
}): Promise<FamilyBarrierRow | null> {
  const now = input.now ?? new Date();
  const updated = await input.query<Parameters<typeof asRow>[0]>(UPDATE_STATE_SQL, [
    (input.orgId ?? DEFAULT_ORG_ID).trim() || DEFAULT_ORG_ID,
    input.business,
    input.familyKey,
    input.state,
    (input.lastError ?? "").slice(0, 240),
    input.outboxId ?? null,
    now.toISOString(),
    input.claimToken,
  ]);
  return updated[0] ? asRow(updated[0]) : null;
}

export async function readInvoiceFamilyBarrier(input: {
  query: Query;
  orgId?: string;
  business: string;
  invoiceId: string;
  invoiceNumber: string;
  revisionKey?: string;
  rootInvoiceId?: string;
  parentInvoiceId?: string;
}): Promise<FamilyBarrierRow | null> {
  if (!(await detectStage1SchemaReady(input.query))) return null;
  const familyKey = invoiceFamilyKey({
    orgId: input.orgId,
    business: input.business,
    invoiceId: input.invoiceId,
    invoiceNumber: input.invoiceNumber,
    revisionKey: input.revisionKey,
    rootInvoiceId: input.rootInvoiceId,
    parentInvoiceId: input.parentInvoiceId,
  });
  const rows = await input.query<Parameters<typeof asRow>[0]>(
    `SELECT org_id, business, family_key, base_family_key, invoice_id, invoice_number, revision_key,
            state, path, claim_token, claimed_at, outbox_id::text AS outbox_id, last_error
       FROM platform.invoice_send_family_barrier
      WHERE org_id = $1 AND business = $2 AND family_key = $3`,
    [(input.orgId ?? DEFAULT_ORG_ID).trim() || DEFAULT_ORG_ID, input.business, familyKey],
  );
  return rows[0] ? asRow(rows[0]) : null;
}

export async function releaseCleanFailedFamilyClaim(input: {
  query: Query;
  orgId?: string;
  business: string;
  familyKey: string;
  claimToken: string;
}): Promise<boolean> {
  const deleted = await input.query<{ family_key: string }>(
    `DELETE FROM platform.invoice_send_family_barrier
      WHERE org_id = $1 AND business = $2 AND family_key = $3 AND claim_token = $4
        AND state IN ('claimed', 'in_flight')
        AND http_post_started_at IS NULL
      RETURNING family_key`,
    [
      (input.orgId ?? DEFAULT_ORG_ID).trim() || DEFAULT_ORG_ID,
      input.business,
      input.familyKey,
      input.claimToken,
    ],
  );
  return deleted.length === 1;
}

/** Gmail-path release. Requires exact org/business/outbox/claim binding and an unstamped barrier. */
export async function releaseBoundGmailFamilyClaim(input: {
  query: Query;
  orgId: string;
  business: string;
  familyKey: string;
  claimToken: string;
  outboxId: string;
  states?: readonly string[];
}): Promise<boolean> {
  const deleted = await input.query<{ family_key: string }>(
    `DELETE FROM platform.invoice_send_family_barrier
      WHERE org_id = $1 AND business = $2 AND family_key = $3 AND claim_token = $4
        AND outbox_id = $5::uuid
        AND state = ANY($6::text[])
        AND http_post_started_at IS NULL
      RETURNING family_key`,
    [
      input.orgId,
      input.business,
      input.familyKey,
      input.claimToken,
      input.outboxId,
      input.states ?? ["claimed", "in_flight"],
    ],
  );
  return deleted.length === 1;
}
