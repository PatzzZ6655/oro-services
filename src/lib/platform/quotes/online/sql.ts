export const SELECT_QUOTE_LINK_COLUMNS = `
  id::text AS id,
  org_id,
  legal_entity_id,
  business,
  quote_id,
  job_id,
  token_hash,
  status,
  recipient_email,
  recipient_name,
  expires_at,
  withdrawn_at,
  withdrawn_reason,
  snapshot_json,
  snapshot_hash,
  published_at,
  accepted_at,
  declined_at,
  created_at,
  updated_at
`.trim();

export const INSERT_QUOTE_LINK_SQL = `
INSERT INTO platform.quote_links (
  id, org_id, legal_entity_id, business, quote_id, job_id, token_hash, status,
  recipient_email, recipient_name, expires_at, withdrawn_at, withdrawn_reason,
  snapshot_json, snapshot_hash, published_at, accepted_at, declined_at, created_at, updated_at
) VALUES (
  $1::uuid, $2, $3, $4, $5, $6, $7, $8,
  $9, $10, $11, $12, $13,
  $14::jsonb, $15, $16, $17, $18, $19, $20
)
`.trim();

export const UPDATE_QUOTE_LINK_SQL = `
UPDATE platform.quote_links SET
  status = $2,
  expires_at = $3,
  withdrawn_at = $4,
  withdrawn_reason = $5,
  snapshot_json = $6::jsonb,
  snapshot_hash = $7,
  published_at = $8,
  accepted_at = $9,
  declined_at = $10,
  updated_at = $11
WHERE id = $1::uuid
`.trim();

export const SELECT_QUOTE_LINK_BY_ID_SQL = `
SELECT ${SELECT_QUOTE_LINK_COLUMNS}
FROM platform.quote_links
WHERE id = $1::uuid
LIMIT 1
`.trim();

export const SELECT_QUOTE_LINK_BY_HASH_SQL = `
SELECT ${SELECT_QUOTE_LINK_COLUMNS}
FROM platform.quote_links
WHERE token_hash = $1
LIMIT 1
`.trim();

export const INSERT_QUOTE_OTP_SQL = `
INSERT INTO platform.quote_otp_challenges (
  id, org_id, legal_entity_id, business, quote_link_id, email, code_hash,
  expires_at, attempts, max_attempts, consumed_at, last_sent_at, created_at
) VALUES (
  $1::uuid, $2, $3, $4, $5::uuid, $6, $7,
  $8, $9, $10, $11, $12, $13
)
`.trim();

export const UPDATE_QUOTE_OTP_SQL = `
UPDATE platform.quote_otp_challenges SET
  attempts = $2,
  consumed_at = $3,
  last_sent_at = $4,
  code_hash = $5,
  expires_at = $6
WHERE id = $1::uuid
`.trim();

export const SELECT_LATEST_QUOTE_OTP_SQL = `
SELECT
  id::text AS id,
  org_id,
  legal_entity_id,
  business,
  quote_link_id::text AS quote_link_id,
  email,
  code_hash,
  expires_at,
  attempts,
  max_attempts,
  consumed_at,
  last_sent_at,
  created_at
FROM platform.quote_otp_challenges
WHERE quote_link_id = $1::uuid AND email = $2
ORDER BY created_at DESC
LIMIT 1
`.trim();

export const CONSUME_OPEN_QUOTE_OTPS_SQL = `
UPDATE platform.quote_otp_challenges
SET consumed_at = $2
WHERE quote_link_id = $1::uuid AND consumed_at IS NULL
`.trim();

export const INSERT_QUOTE_AUDIT_SQL = `
INSERT INTO platform.quote_acceptance_audit (
  id, org_id, legal_entity_id, business, quote_link_id, action,
  signer_name, signer_email, po_number, note, otp_verified_at,
  snapshot_hash, ip_hash, user_agent, created_at
) VALUES (
  $1::uuid, $2, $3, $4, $5::uuid, $6,
  $7, $8, $9, $10, $11,
  $12, $13, $14, $15
)
`.trim();

export const SELECT_QUOTE_AUDIT_SQL = `
SELECT
  id::text AS id,
  org_id,
  legal_entity_id,
  business,
  quote_link_id::text AS quote_link_id,
  action,
  signer_name,
  signer_email,
  po_number,
  note,
  otp_verified_at,
  snapshot_hash,
  ip_hash,
  user_agent,
  created_at
FROM platform.quote_acceptance_audit
WHERE quote_link_id = $1::uuid
ORDER BY created_at ASC
`.trim();
