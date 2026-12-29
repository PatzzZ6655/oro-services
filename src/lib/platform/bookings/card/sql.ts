export const SELECT_BOOKING_CARD_COLUMNS = `
  id::text AS id,
  org_id,
  legal_entity_id,
  business,
  job_id,
  token_hash,
  status,
  scheduled_start,
  scheduled_end,
  timezone,
  property_suburb,
  property_address,
  agency_company_name,
  tenant_first_name,
  tenant_email,
  pm_email,
  work_items_json,
  first_notification_sent_at,
  first_notification_planned_at,
  revoked_at,
  created_at,
  updated_at
`.trim();

export const INSERT_BOOKING_CARD_SQL = `
INSERT INTO platform.booking_cards (
  id, org_id, legal_entity_id, business, job_id, token_hash, status,
  scheduled_start, scheduled_end, timezone, property_suburb, property_address,
  agency_company_name, tenant_first_name, tenant_email, pm_email, work_items_json,
  first_notification_sent_at, first_notification_planned_at, revoked_at, created_at, updated_at
) VALUES (
  $1::uuid, $2, $3, $4, $5, $6, $7,
  $8, $9, $10, $11, $12,
  $13, $14, $15, $16, $17::jsonb,
  $18, $19, $20, $21, $22
)
`.trim();

export const UPDATE_BOOKING_CARD_SQL = `
UPDATE platform.booking_cards SET
  status = $2,
  scheduled_start = $3,
  scheduled_end = $4,
  timezone = $5,
  property_suburb = $6,
  property_address = $7,
  agency_company_name = $8,
  tenant_first_name = $9,
  tenant_email = $10,
  pm_email = $11,
  work_items_json = $12::jsonb,
  first_notification_sent_at = $13,
  first_notification_planned_at = $14,
  revoked_at = $15,
  updated_at = $16
WHERE id = $1::uuid
`.trim();

export const SELECT_BOOKING_CARD_BY_ID_SQL = `
SELECT ${SELECT_BOOKING_CARD_COLUMNS}
FROM platform.booking_cards
WHERE id = $1::uuid
LIMIT 1
`.trim();

export const SELECT_BOOKING_CARD_BY_HASH_SQL = `
SELECT ${SELECT_BOOKING_CARD_COLUMNS}
FROM platform.booking_cards
WHERE token_hash = $1
LIMIT 1
`.trim();

export const INSERT_BOOKING_RESCHEDULE_SQL = `
INSERT INTO platform.booking_reschedule_requests (
  id, org_id, legal_entity_id, business, booking_card_id, requested_slots_json,
  reason, status, reviewed_by, reviewed_at, decision_note, ip_hash, user_agent, created_at
) VALUES (
  $1::uuid, $2, $3, $4, $5::uuid, $6::jsonb,
  $7, $8, $9, $10, $11, $12, $13, $14
)
`.trim();

export const UPDATE_BOOKING_RESCHEDULE_SQL = `
UPDATE platform.booking_reschedule_requests SET
  status = $2,
  reviewed_by = $3,
  reviewed_at = $4,
  decision_note = $5
WHERE id = $1::uuid
`.trim();

export const SELECT_BOOKING_RESCHEDULE_COLUMNS = `
  id::text AS id,
  org_id,
  legal_entity_id,
  business,
  booking_card_id::text AS booking_card_id,
  requested_slots_json,
  reason,
  status,
  reviewed_by,
  reviewed_at,
  decision_note,
  ip_hash,
  user_agent,
  created_at
`.trim();

export const SELECT_BOOKING_RESCHEDULE_BY_ID_SQL = `
SELECT ${SELECT_BOOKING_RESCHEDULE_COLUMNS}
FROM platform.booking_reschedule_requests
WHERE id = $1::uuid
LIMIT 1
`.trim();

export const SELECT_BOOKING_RESCHEDULE_FOR_CARD_SQL = `
SELECT ${SELECT_BOOKING_RESCHEDULE_COLUMNS}
FROM platform.booking_reschedule_requests
WHERE booking_card_id = $1::uuid
ORDER BY created_at ASC
`.trim();

export const SELECT_PENDING_BOOKING_RESCHEDULE_SQL = `
SELECT ${SELECT_BOOKING_RESCHEDULE_COLUMNS}
FROM platform.booking_reschedule_requests
WHERE booking_card_id = $1::uuid AND status = 'pending'
ORDER BY created_at DESC
LIMIT 1
`.trim();
