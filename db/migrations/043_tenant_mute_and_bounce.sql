-- Per-tenant wrong phone / wrong email mutes, plus permanent intro bounces.
-- Additive only. Apply on br-soft-paper-a7pdzxfd, never production.
-- Original phone and email values stay on the contact. Mute is a flag.

CREATE TABLE IF NOT EXISTS platform.contact_mutes (
  job_id text NOT NULL,
  kind text NOT NULL,
  value text NOT NULL,
  muted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, kind, value)
);

CREATE TABLE IF NOT EXISTS platform.intro_bounces (
  job_id text PRIMARY KEY,
  business text NOT NULL DEFAULT '',
  recipient text NOT NULL DEFAULT '',
  status_code text NOT NULL DEFAULT '',
  detail text NOT NULL DEFAULT '',
  bounced_at timestamptz NOT NULL DEFAULT now(),
  alerted_at timestamptz,
  cleared_at timestamptz
);
