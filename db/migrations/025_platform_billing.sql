-- Shadow quotes and tax invoices. This file is not applied by the pull request.
-- Apply it only on the platform test branch after merge. Do not run it on production.
-- Additive. No existing table is altered.
-- taxonomy awaiting Pat's approval

CREATE TABLE IF NOT EXISTS platform.billing_docs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('quote', 'invoice')),
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  job_id text NOT NULL,
  is_test boolean NOT NULL DEFAULT true,
  shadow boolean NOT NULL DEFAULT true,
  number text,
  number_base text,
  suffix text NOT NULL DEFAULT '',
  revision int NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'superseded', 'issued', 'void')),
  invoice_type text NULL CHECK (invoice_type IN ('general', 'deposit', 'stage1', 'stage2', 'final')),
  pricing_type text NULL CHECK (pricing_type IN ('one', 'two')),
  customer_name text,
  property_address text,
  suburb text,
  sections jsonb NOT NULL DEFAULT '{}'::jsonb,
  job_type_id text NULL,
  trade text NULL,
  amount_ex_gst numeric(12, 2),
  gst numeric(12, 2),
  total_inc_gst numeric(12, 2),
  option_a_min numeric(12, 2),
  option_a_max numeric(12, 2),
  option_b_min numeric(12, 2),
  option_b_max numeric(12, 2),
  deposit_pct numeric(5, 2),
  issue_date date,
  due_date date,
  valid_until date,
  amount_source text NULL CHECK (amount_source IN ('hand', 'backfill_pdf', 'notion')),
  gdoc_id text,
  pdf_id text,
  make_hook_used boolean NOT NULL DEFAULT false,
  qbo_ref text,
  supersedes_id uuid,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  note text
);

CREATE UNIQUE INDEX IF NOT EXISTS billing_docs_revision
  ON platform.billing_docs (job_id, kind, (coalesce(invoice_type, '')), revision);

CREATE UNIQUE INDEX IF NOT EXISTS billing_docs_issued_number
  ON platform.billing_docs (number)
  WHERE status = 'issued' AND number IS NOT NULL;

CREATE INDEX IF NOT EXISTS billing_docs_recent
  ON platform.billing_docs (business, kind, created_at DESC);

CREATE TABLE IF NOT EXISTS platform.billing_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doc_id uuid NOT NULL REFERENCES platform.billing_docs (id) ON DELETE CASCADE,
  position int,
  kind text CHECK (kind IN (
    'labour', 'materials', 'combined', 'as_quoted', 'call_out', 'discount',
    'deposit_deduction', 'variation', 'disposal', 'option_a', 'option_b', 'custom'
  )),
  label text,
  description text,
  qty numeric,
  unit_ex numeric(12, 2),
  amount_ex numeric(12, 2),
  gst numeric(12, 2),
  amount_inc numeric(12, 2)
);

CREATE TABLE IF NOT EXISTS platform.billing_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doc_id uuid NULL REFERENCES platform.billing_docs (id) ON DELETE CASCADE,
  actor text,
  action text,
  detail jsonb,
  at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS platform.billing_sequences_shadow (
  key text PRIMARY KEY CHECK (key IN ('inv', 'quote')),
  next int NOT NULL DEFAULT 1
);

INSERT INTO platform.billing_sequences_shadow (key, next) VALUES ('inv', 1), ('quote', 1)
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS platform.job_types (
  id text PRIMARY KEY,
  trade text,
  label_en text,
  label_zh text,
  sort int,
  status text CHECK (status IN ('proposed', 'approved', 'retired')) DEFAULT 'proposed',
  keywords text[] NOT NULL DEFAULT '{}'
);

-- taxonomy awaiting Pat's approval
INSERT INTO platform.job_types (id, trade, label_en, label_zh, sort, status, keywords) VALUES
  ('plumbing-hot-water', 'Plumbing', 'Hot water system install', '热水系统安装', 10, 'proposed', ARRAY['hot water', 'hws']),
  ('plumbing-blocked-drain', 'Plumbing', 'Blocked drain', '堵塞排水', 20, 'proposed', ARRAY['blocked drain', 'blockage']),
  ('plumbing-toilet', 'Plumbing', 'Toilet repair', '马桶维修', 30, 'proposed', ARRAY['toilet', 'cistern']),
  ('plumbing-tap', 'Plumbing', 'Tap or mixer', '水龙头', 40, 'proposed', ARRAY['tap', 'mixer']),
  ('plumbing-leak', 'Plumbing', 'Leak repair', '漏水维修', 50, 'proposed', ARRAY['leak', 'leaking']),
  ('plumbing-gas', 'Plumbing', 'Gas appliance', '燃气设备', 60, 'proposed', ARRAY['gas heater', 'gas cooktop']),
  ('building-roof', 'Building', 'Roof repair', '屋顶维修', 70, 'proposed', ARRAY['roof', 'gutter']),
  ('building-deck', 'Building', 'Deck repair', '露台维修', 80, 'proposed', ARRAY['deck', 'decking']),
  ('building-fence', 'Building', 'Fence repair', '围栏维修', 90, 'proposed', ARRAY['fence', 'fencing']),
  ('building-plaster', 'Building', 'Plaster repair', '墙面修补', 100, 'proposed', ARRAY['plaster', 'gyprock']),
  ('building-paint', 'Building', 'Painting', '油漆', 110, 'proposed', ARRAY['paint', 'painting']),
  ('building-door', 'Building', 'Door repair', '门维修', 120, 'proposed', ARRAY['door', 'lock']),
  ('building-general', 'Building', 'General repair', '一般维修', 130, 'proposed', ARRAY['general repair', 'handyman'])
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS platform.price_index (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source text CHECK (source IN ('own_invoice', 'own_quote', 'external_quote')),
  source_ref text,
  business text NULL,
  issued_on date,
  suburb text,
  trade text,
  job_type_id text,
  description_text text,
  amount_ex_gst numeric(12, 2),
  amount_basis text CHECK (amount_basis IN ('final', 'quoted', 'option_range')),
  labour_hours numeric,
  doc_ref text,
  parse_confidence text CHECK (parse_confidence IN ('high', 'review')),
  reviewed boolean DEFAULT false,
  excluded boolean DEFAULT false,
  excluded_reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
