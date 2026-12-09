import type { Query } from "@/lib/jobs/queries";
import type { Business } from "@/lib/jobs-app/types";

/** The next number after the higher of the rows already reserved and the outside scan. */
export function reservedSequence(foundMax: number, externalHighest: number): number {
  return Math.max(foundMax, externalHighest) + 1;
}

/**
 * Reserves the next EMB_Q_ or EMP_Q_ number inside one locked statement.
 * Two clicks wait on the same lock, so they cannot read the same maximum.
 * The number is kept even if the Doc copy later fails.
 */
export async function claimRealQuoteNumber(input: { query: Query; business: Business; jobId: string; externalHighest: number }): Promise<string | null> {
  const prefix = input.business === "emoro" ? "EMB_Q_" : "EMP_Q_";
  const pattern = `${prefix}(\\d+)`;
  try {
    const rows = await input.query<{ number: string }>(
      `WITH locked AS (SELECT pg_advisory_xact_lock(hashtext($1))),
       found AS (
         SELECT COALESCE(MAX((regexp_match(number, $2))[1]::int), 0) AS n
         FROM platform.billing_docs, locked
         WHERE business = $3 AND kind = 'quote' AND number ~ $2
       ),
       picked AS (SELECT GREATEST(found.n, $4::int) + 1 AS seq FROM found),
       rev AS (
         SELECT coalesce(max(revision), 0) + 1 AS revision
         FROM platform.billing_docs, locked
         WHERE replace(job_id, '-', '') = replace($5, '-', '') AND kind = 'quote' AND coalesce(invoice_type, '') = ''
       )
       INSERT INTO platform.billing_docs (
         kind, business, job_id, is_test, shadow, number, suffix, revision, status,
         make_hook_used, created_by, note, sections
       )
       SELECT 'quote', $3, $5, false, false,
         $6 || lpad(picked.seq::text, 4, '0'),
         '', rev.revision, 'draft', false, 'quote-live',
         $6 || lpad(picked.seq::text, 4, '0'), '{}'::jsonb
       FROM picked, rev
       RETURNING number`,
      [`quote-live:${input.business}`, pattern, input.business, input.externalHighest, input.jobId, prefix],
    );
    return rows[0]?.number ?? null;
  } catch {
    return null;
  }
}
