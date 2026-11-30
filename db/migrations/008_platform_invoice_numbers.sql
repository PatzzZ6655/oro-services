-- Invoice numbers and versions. Production migrators do not run this file.
-- Apply it on Neon branch br-soft-paper-a7pdzxfd. Additive only.

CREATE TABLE IF NOT EXISTS platform.invoice_sequences (
  business text PRIMARY KEY,
  next_invoice integer NOT NULL,
  next_credit integer NOT NULL
);

CREATE TABLE IF NOT EXISTS platform.invoice_versions (
  number text NOT NULL,
  revision integer NOT NULL,
  business text NOT NULL,
  amount text NOT NULL,
  paid boolean NOT NULL DEFAULT false,
  reason text NOT NULL,
  kind text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (number, revision, kind)
);

CREATE TABLE IF NOT EXISTS platform.invoice_audit (
  id text PRIMARY KEY,
  actor text NOT NULL,
  action text NOT NULL,
  reason text NOT NULL,
  at timestamptz NOT NULL,
  number text NOT NULL
);
