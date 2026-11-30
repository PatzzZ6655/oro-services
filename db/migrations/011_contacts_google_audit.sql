-- One row per Google Contacts write. No tokens and no phone numbers.

CREATE TABLE IF NOT EXISTS contacts_google_audit (
  id text PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  actor text NOT NULL,
  job_id text NOT NULL,
  action text NOT NULL,
  contact_name text NOT NULL,
  address text NOT NULL,
  detail text NOT NULL
);
