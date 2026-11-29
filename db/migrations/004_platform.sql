-- P0 copy of the Notion job workflow. New schema only.
-- Production migrators do not run this file. Apply it on a Neon test branch.
-- Aftercare reminder, due, and end dates are computed from start_date and are not stored.

CREATE SCHEMA IF NOT EXISTS platform;

CREATE TABLE IF NOT EXISTS platform.properties (
  notion_id text PRIMARY KEY,
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  address text NOT NULL,
  notion_created_at timestamptz,
  copied_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS platform_properties_business ON platform.properties (business);

CREATE TABLE IF NOT EXISTS platform.contacts (
  notion_id text PRIMARY KEY,
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  name text NOT NULL,
  phone text,
  email text,
  role text NOT NULL CHECK (role IN ('tenant', 'owner', 'neighbour', 'other', 'customer')),
  notion_created_at timestamptz,
  copied_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS platform_contacts_business ON platform.contacts (business, role);

CREATE TABLE IF NOT EXISTS platform.jobs (
  notion_id text PRIMARY KEY,
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  title text NOT NULL,
  description text,
  status text,
  priority text,
  contact_state text NOT NULL CHECK (contact_state IN ('has_contact', 'contact_pending', 'vacant_key_pickup')),
  property_id text REFERENCES platform.properties (notion_id),
  customer_id text REFERENCES platform.contacts (notion_id),
  scheduled_at text,
  completed_at text,
  departed_at text,
  key_pickup_on text,
  keys_returned boolean NOT NULL DEFAULT false,
  keys_returned_at text,
  key_email_status text,
  neighbour_contacted text,
  neighbour_contacted_at timestamptz,
  rework boolean NOT NULL DEFAULT false,
  address_url text,
  total_cost_inc_gst numeric(12, 2),
  notion_created_at timestamptz,
  copied_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS platform_jobs_business ON platform.jobs (business, contact_state);

CREATE TABLE IF NOT EXISTS platform.job_contacts (
  job_id text NOT NULL REFERENCES platform.jobs (notion_id) ON DELETE CASCADE,
  contact_id text NOT NULL REFERENCES platform.contacts (notion_id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('tenant', 'owner', 'neighbour', 'other', 'customer')),
  PRIMARY KEY (job_id, contact_id)
);

CREATE TABLE IF NOT EXISTS platform.quotes (
  notion_id text PRIMARY KEY,
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  quote_number text NOT NULL,
  job_id text REFERENCES platform.jobs (notion_id),
  property_id text REFERENCES platform.properties (notion_id),
  customer_id text REFERENCES platform.contacts (notion_id),
  status text,
  pricing_type text,
  selected_option text,
  issue_date text,
  quoted_amount_ex_gst numeric(12, 2),
  option_a_min numeric(12, 2),
  option_a_max numeric(12, 2),
  option_b_min numeric(12, 2),
  option_b_max numeric(12, 2),
  note text,
  notion_created_at timestamptz,
  copied_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS platform_quotes_business ON platform.quotes (business);

CREATE TABLE IF NOT EXISTS platform.invoices (
  notion_id text PRIMARY KEY,
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  invoice_number text NOT NULL,
  job_id text REFERENCES platform.jobs (notion_id),
  property_id text REFERENCES platform.properties (notion_id),
  customer_id text REFERENCES platform.contacts (notion_id),
  status text,
  invoice_type text,
  issue_date text,
  paid_date text,
  amount_ex_gst numeric(12, 2),
  notion_created_at timestamptz,
  copied_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS platform_invoices_business ON platform.invoices (business);

CREATE TABLE IF NOT EXISTS platform.warranties (
  notion_id text PRIMARY KEY,
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  warranty_number text NOT NULL,
  job_id text REFERENCES platform.jobs (notion_id),
  status text,
  aftercare_stage text,
  start_date text,
  last_aftercare_completed text,
  notion_created_at timestamptz,
  copied_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS platform_warranties_business ON platform.warranties (business);

CREATE TABLE IF NOT EXISTS platform.documents (
  id text PRIMARY KEY,
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  parent_kind text NOT NULL CHECK (parent_kind IN ('quote', 'invoice', 'warranty')),
  parent_id text NOT NULL,
  label text NOT NULL,
  external_id text,
  url text,
  copied_at timestamptz NOT NULL DEFAULT now(),
  CHECK (external_id IS NOT NULL OR url IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS platform_documents_parent ON platform.documents (parent_kind, parent_id);
