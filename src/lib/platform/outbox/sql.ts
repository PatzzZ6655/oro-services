const EMAIL_OUTBOX_COLUMNS = `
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
  logical_send_key,
  provider_message_id,
  delivered_rfc_message_id,
  transport,
  revision_key,
  attempt_count,
  last_error,
  payload,
  created_at,
  updated_at
`.trim();

const EMAIL_OUTBOX_OUTBOX_COLUMNS = `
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
  outbox.logical_send_key,
  outbox.provider_message_id,
  outbox.delivered_rfc_message_id,
  outbox.transport,
  outbox.revision_key,
  outbox.attempt_count,
  outbox.last_error,
  outbox.payload,
  outbox.created_at,
  outbox.updated_at
`.trim();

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
  ${EMAIL_OUTBOX_OUTBOX_COLUMNS}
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
  scheduled_send_at, smtp_message_id, reconciliation_ref, payload, created_at, updated_at,
  logical_send_key, transport, revision_key
) VALUES (
  $1::uuid, $2, $3, $4, $5, $6, $7, 'queued',
  $8, '', $9, $10::jsonb, $11, $11,
  $12, $13, $14
)
ON CONFLICT DO NOTHING
RETURNING
  ${EMAIL_OUTBOX_COLUMNS}
`.trim();

export const SELECT_EMAIL_OUTBOX_BY_KEY_SQL = `
SELECT
  ${EMAIL_OUTBOX_COLUMNS}
FROM platform.email_outbox
WHERE idempotency_key = $1
LIMIT 1
`.trim();

export const SELECT_ACTIVE_EMAIL_OUTBOX_BY_LOGICAL_KEY_SQL = `
SELECT
  ${EMAIL_OUTBOX_COLUMNS}
FROM platform.email_outbox
WHERE org_id = $1
  AND business = $2
  AND logical_send_key = $3
  AND status IN ('queued', 'sending', 'unknown', 'sent')
LIMIT 1
`.trim();

export const SELECT_EMAIL_OUTBOX_BY_ID_SQL = `
SELECT
  ${EMAIL_OUTBOX_COLUMNS}
FROM platform.email_outbox
WHERE id = $1::uuid
LIMIT 1
`.trim();
