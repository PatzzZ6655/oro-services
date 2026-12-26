-- Central Service Catalogue for Price List, Quotation, and Tax Invoice.
-- Additive only. Apply on br-soft-paper-a7pdzxfd, never production.
-- Does not alter platform.price_index, platform.price_history_entries, or platform.price_reference_stats.
-- org_id is the future SaaS account key. Do not name it tenant_id, because tenant already means renter.
-- business stays the legal/billing entity, decoupled from trade_category.
-- Catalogue money columns stay ex GST. Specialist leak detection is published as
-- $550-$750 inc GST, stored as the lossless ex-GST pair 500.00 and 681.82.

CREATE TABLE IF NOT EXISTS platform.service_catalogue (
  service_id text PRIMARY KEY,
  org_id text NOT NULL DEFAULT 'oro',
  business text NOT NULL CHECK (business IN ('emoro', 'emporo')),
  trade_category text NOT NULL CHECK (trade_category IN ('plumbing', 'handyman', 'specialist_partner')),
  price_list_wording text NOT NULL DEFAULT '',
  quotation_wording text NOT NULL DEFAULT '',
  tax_invoice_wording text NOT NULL DEFAULT '',
  standard_rate_ex_gst numeric(12, 2),
  billing_unit text NOT NULL CHECK (billing_unit IN ('hour', 'fixed', 'indicative_range')),
  indicative_range_min_ex_gst numeric(12, 2),
  indicative_range_max_ex_gst numeric(12, 2),
  included_minutes integer,
  increment_minutes integer NOT NULL DEFAULT 15,
  additional_rate_ex_gst numeric(12, 2),
  same_visit_eligible boolean NOT NULL DEFAULT true,
  gst_applicable boolean NOT NULL DEFAULT true,
  active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    billing_unit <> 'indicative_range'
    OR (
      indicative_range_min_ex_gst IS NOT NULL
      AND indicative_range_max_ex_gst IS NOT NULL
      AND indicative_range_min_ex_gst <= indicative_range_max_ex_gst
    )
  ),
  CHECK (
    billing_unit = 'indicative_range'
    OR standard_rate_ex_gst IS NOT NULL
  )
);

CREATE INDEX IF NOT EXISTS service_catalogue_org_business_trade
  ON platform.service_catalogue (org_id, business, trade_category, active, sort_order);

INSERT INTO platform.service_catalogue (
  service_id, org_id, business, trade_category,
  price_list_wording, quotation_wording, tax_invoice_wording,
  standard_rate_ex_gst, billing_unit,
  indicative_range_min_ex_gst, indicative_range_max_ex_gst,
  included_minutes, increment_minutes, additional_rate_ex_gst,
  same_visit_eligible, gst_applicable, active, sort_order
)
SELECT
  'emp-plumb-unclog-waste-basin', 'oro', 'emporo', 'plumbing',
  'Unclogging Waste & Basin Drain with O-Ring Replacement — 1-hour minimum $300.00 ex GST, additional on-site time $30.00 per 15 minutes.',
  'Attend to clear the blocked waste and basin drain, restore drainage, and replace the perished trap O-ring where required.',
  'Unclogging Waste & Basin Drain with O-Ring Replacement (1-hr Minimum)',
  300.00, 'hour',
  NULL, NULL,
  60, 15, 30.00,
  true, true, true, 10
WHERE NOT EXISTS (
  SELECT 1 FROM platform.service_catalogue WHERE service_id = 'emp-plumb-unclog-waste-basin'
);

INSERT INTO platform.service_catalogue (
  service_id, org_id, business, trade_category,
  price_list_wording, quotation_wording, tax_invoice_wording,
  standard_rate_ex_gst, billing_unit,
  indicative_range_min_ex_gst, indicative_range_max_ex_gst,
  included_minutes, increment_minutes, additional_rate_ex_gst,
  same_visit_eligible, gst_applicable, active, sort_order
)
SELECT
  'emp-plumb-initial-leak-investigation', 'oro', 'emporo', 'plumbing',
  'Initial Water Leak Investigation & Pressure Testing — 30-minute minimum $180.00 ex GST, additional on-site time $30.00 per 15 minutes.',
  'Inspect accessible internal and external fittings and pressure-test the supply line. This attendance records the conditions found and does not locate a concealed leak.',
  'Initial Water Leak Investigation & Pressure Testing (30 mins Minimum)',
  180.00, 'hour',
  NULL, NULL,
  30, 15, 30.00,
  true, true, true, 20
WHERE NOT EXISTS (
  SELECT 1 FROM platform.service_catalogue WHERE service_id = 'emp-plumb-initial-leak-investigation'
);

INSERT INTO platform.service_catalogue (
  service_id, org_id, business, trade_category,
  price_list_wording, quotation_wording, tax_invoice_wording,
  standard_rate_ex_gst, billing_unit,
  indicative_range_min_ex_gst, indicative_range_max_ex_gst,
  included_minutes, increment_minutes, additional_rate_ex_gst,
  same_visit_eligible, gst_applicable, active, sort_order
)
SELECT
  'emp-plumb-general-first-hour', 'oro', 'emporo', 'plumbing',
  'General Plumbing Labour — 1-hour minimum $300.00 ex GST, additional on-site time $30.00 per 15 minutes.',
  'Provide general plumbing labour for the listed repair or maintenance items during this attendance.',
  'General Plumbing Labour (1-hr Minimum)',
  300.00, 'hour',
  NULL, NULL,
  60, 15, 30.00,
  true, true, true, 30
WHERE NOT EXISTS (
  SELECT 1 FROM platform.service_catalogue WHERE service_id = 'emp-plumb-general-first-hour'
);

INSERT INTO platform.service_catalogue (
  service_id, org_id, business, trade_category,
  price_list_wording, quotation_wording, tax_invoice_wording,
  standard_rate_ex_gst, billing_unit,
  indicative_range_min_ex_gst, indicative_range_max_ex_gst,
  included_minutes, increment_minutes, additional_rate_ex_gst,
  same_visit_eligible, gst_applicable, active, sort_order
)
SELECT
  'emp-partner-specialist-leak-detection', 'oro', 'emporo', 'specialist_partner',
  'Specialist Electronic Leak Detection (partner contractor) — indicative range $550.00–$750.00 inc GST, depending on the detection equipment required.',
  'Engage a specialist electronic/acoustic leak detection contractor to pinpoint a concealed supply leak. Indicative fee $550.00–$750.00 inc GST. Remedial repair is quoted separately after the leak is located.',
  'Specialist Electronic Leak Detection (indicative range $550.00–$750.00 inc GST)',
  NULL, 'indicative_range',
  500.00, 681.82,
  NULL, 15, NULL,
  false, true, true, 40
WHERE NOT EXISTS (
  SELECT 1 FROM platform.service_catalogue WHERE service_id = 'emp-partner-specialist-leak-detection'
);

INSERT INTO platform.service_catalogue (
  service_id, org_id, business, trade_category,
  price_list_wording, quotation_wording, tax_invoice_wording,
  standard_rate_ex_gst, billing_unit,
  indicative_range_min_ex_gst, indicative_range_max_ex_gst,
  included_minutes, increment_minutes, additional_rate_ex_gst,
  same_visit_eligible, gst_applicable, active, sort_order
)
SELECT
  'emb-handy-general-labour', 'oro', 'emoro', 'handyman',
  'Handyman Labour — $80.00 per hour ex GST, calculated in 15-minute increments ($20.00 per 15 minutes). Plumbing rates do not apply.',
  'Provide handyman labour for the listed maintenance items. Charged at $80.00 per hour ex GST in 15-minute increments.',
  'Handyman Labour',
  80.00, 'hour',
  NULL, NULL,
  60, 15, 20.00,
  true, true, true, 50
WHERE NOT EXISTS (
  SELECT 1 FROM platform.service_catalogue WHERE service_id = 'emb-handy-general-labour'
);

INSERT INTO platform.service_catalogue (
  service_id, org_id, business, trade_category,
  price_list_wording, quotation_wording, tax_invoice_wording,
  standard_rate_ex_gst, billing_unit,
  indicative_range_min_ex_gst, indicative_range_max_ex_gst,
  included_minutes, increment_minutes, additional_rate_ex_gst,
  same_visit_eligible, gst_applicable, active, sort_order
)
SELECT
  'emb-handy-door-hardware', 'oro', 'emoro', 'handyman',
  'Door, Gate & Lock Hardware — handyman labour $80.00 per hour ex GST in 15-minute increments. Minor consumables $10.00 or less included, materials over $10.00 charged at cost plus 30%.',
  'Adjust, repair, or replace the listed door, gate, or lock hardware. Handyman labour is charged separately from plumbing.',
  'Door, Gate & Lock Hardware (Handyman)',
  80.00, 'hour',
  NULL, NULL,
  60, 15, 20.00,
  true, true, true, 60
WHERE NOT EXISTS (
  SELECT 1 FROM platform.service_catalogue WHERE service_id = 'emb-handy-door-hardware'
);
