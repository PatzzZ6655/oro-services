/** 056-compatible column list. Safe on production schema before 067. */
export const EMAIL_OUTBOX_COLUMNS_056 = `
  id::text AS id,
  org_id,
  business,
  job_id,
  invoice_id,
  channel,
  idempotency_key,
  status,
  scheduled_send_at,
  canceled_at,
  claimed_at,
  claim_token,
  sent_at,
  smtp_message_id,
  reconciliation_ref,
  attempt_count,
  last_error,
  payload,
  created_at,
  updated_at
`.trim();

const EMAIL_OUTBOX_OUTBOX_COLUMNS_056 = `
  outbox.id::text AS id,
  outbox.org_id,
  outbox.business,
  outbox.job_id,
  outbox.invoice_id,
  outbox.channel,
  outbox.idempotency_key,
  outbox.status,
  outbox.scheduled_send_at,
  outbox.canceled_at,
  outbox.claimed_at,
  outbox.claim_token,
  outbox.sent_at,
  outbox.smtp_message_id,
  outbox.reconciliation_ref,
  outbox.attempt_count,
  outbox.last_error,
  outbox.payload,
  outbox.created_at,
  outbox.updated_at
`.trim();

/** 067 column list. Use only after schema-readiness detection succeeds. */
export const EMAIL_OUTBOX_COLUMNS_067 = `
  ${EMAIL_OUTBOX_COLUMNS_056},
  logical_send_key,
  provider_message_id,
  delivered_rfc_message_id,
  transport,
  revision_key
`.trim();

/** Default shared column list stays 056-compatible. */
export const EMAIL_OUTBOX_COLUMNS = EMAIL_OUTBOX_COLUMNS_056;

/** Claim due queued mail. Callers must run this in a transaction. */
export const CLAIM_DUE_EMAIL_OUTBOX_SQL = `
WITH due AS (
  SELECT id
  FROM platform.email_outbox
  WHERE status = 'queued'
    AND scheduled_send_at <= $1
    AND canceled_at IS NULL
    AND (payload->>'isolatedMock' IS NULL OR payload->>'isolatedMock' <> 'true')
    AND (payload->>'a9bControlledTest' IS NULL OR payload->>'a9bControlledTest' <> 'true')
  ORDER BY scheduled_send_at, created_at
  FOR UPDATE SKIP LOCKED
  LIMIT $2
)
UPDATE platform.email_outbox AS outbox
SET status = 'sending',
    claimed_at = $1,
    claim_token = $3,
    attempt_count = outbox.attempt_count + 1,
    updated_at = $1
FROM due
WHERE outbox.id = due.id
RETURNING
  ${EMAIL_OUTBOX_OUTBOX_COLUMNS_056}
`.trim();

export const CANCEL_QUEUED_EMAIL_OUTBOX_SQL = `
UPDATE platform.email_outbox
SET status = 'canceled',
    canceled_at = $2,
    updated_at = $2
WHERE id = $1::uuid
  AND status = 'queued'
  AND claimed_at IS NULL
  AND claim_token IS NULL
RETURNING
  id::text AS id,
  status,
  canceled_at,
  claimed_at,
  claim_token
`.trim();

export const INSERT_EMAIL_OUTBOX_SQL = `
INSERT INTO platform.email_outbox (
  id, org_id, business, job_id, invoice_id, channel, idempotency_key, status,
  scheduled_send_at, smtp_message_id, reconciliation_ref, payload, created_at, updated_at
) VALUES (
  $1::uuid, $2, $3, $4, $5, $6, $7, 'queued',
  $8, '', $9, $10::jsonb, $11, $11
)
ON CONFLICT (idempotency_key) DO NOTHING
RETURNING
  ${EMAIL_OUTBOX_COLUMNS_056}
`.trim();

export const INSERT_EMAIL_OUTBOX_067_SQL = `
INSERT INTO platform.email_outbox (
  id, org_id, business, job_id, invoice_id, channel, idempotency_key, status,
  scheduled_send_at, smtp_message_id, reconciliation_ref, payload, created_at, updated_at,
  logical_send_key, transport, revision_key
) VALUES (
  $1::uuid, $2, $3, $4, $5, $6, $7, 'queued',
  $8, '', $9, $10::jsonb, $11, $11,
  $12, $13, $14
)
ON CONFLICT DO NOTHING
RETURNING
  ${EMAIL_OUTBOX_COLUMNS_067}
`.trim();

export const SELECT_EMAIL_OUTBOX_BY_KEY_SQL = `
SELECT
  ${EMAIL_OUTBOX_COLUMNS_056}
FROM platform.email_outbox
WHERE idempotency_key = $1
LIMIT 1
`.trim();

export const SELECT_EMAIL_OUTBOX_BY_KEY_067_SQL = `
SELECT
  ${EMAIL_OUTBOX_COLUMNS_067}
FROM platform.email_outbox
WHERE idempotency_key = $1
LIMIT 1
`.trim();

export const SELECT_CLAIMED_HISTORY_BY_LOGICAL_KEY_SQL = `
SELECT
  ${EMAIL_OUTBOX_COLUMNS_067}
FROM platform.email_outbox
WHERE org_id = $1
  AND business = $2
  AND logical_send_key = $3
  AND NOT (
    status = 'canceled'
    AND claimed_at IS NULL
    AND claim_token IS NULL
  )
LIMIT 1
`.trim();

export const SELECT_LEDGER_BY_LOGICAL_KEY_SQL = `
SELECT id::text AS id
  FROM platform.email_send_attempt_ledger
 WHERE org_id = $1
   AND business = $2
   AND logical_send_key = $3
 LIMIT 1
`.trim();

export const SELECT_LEGACY_A9B_INVOICE_HISTORY_SQL = `
SELECT
  ${EMAIL_OUTBOX_COLUMNS_067}
FROM platform.email_outbox
WHERE org_id = $1
  AND business = $2
  AND channel = 'tax_invoice'
  AND invoice_id = $3
  AND payload->>'a9bControlledTest' = 'true'
  AND NOT (
    status = 'canceled'
    AND claimed_at IS NULL
    AND claim_token IS NULL
  )
LIMIT 1
`.trim();

export const SELECT_EMAIL_OUTBOX_BY_ID_SQL = `
SELECT
  ${EMAIL_OUTBOX_COLUMNS_056}
FROM platform.email_outbox
WHERE id = $1::uuid
LIMIT 1
`.trim();

export const SELECT_EMAIL_OUTBOX_BY_ID_067_SQL = `
SELECT
  ${EMAIL_OUTBOX_COLUMNS_067}
FROM platform.email_outbox
WHERE id = $1::uuid
LIMIT 1
`.trim();
