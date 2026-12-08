-- Native voucher library. Additive only.
-- Apply on br-soft-paper-a7pdzxfd, never br-dry-field-a79cq56f.

CREATE TABLE IF NOT EXISTS platform.vouchers (
  code text PRIMARY KEY,
  job_id text NOT NULL,
  business text NOT NULL,
  phone text NOT NULL DEFAULT '',
  address text NOT NULL DEFAULT '',
  amount numeric NOT NULL DEFAULT 60,
  issued_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  status text NOT NULL DEFAULT 'issued',
  redeemed_job_id text NOT NULL DEFAULT '',
  redeemed_at timestamptz,
  notes text NOT NULL DEFAULT ''
);
