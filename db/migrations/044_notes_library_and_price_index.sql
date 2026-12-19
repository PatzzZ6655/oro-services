-- Own notes library and price reference index.
-- Additive only. Apply on br-soft-paper-a7pdzxfd, never production.
-- Existing Notion libraries stay in place. This file does not change templates or /terms.

CREATE TABLE IF NOT EXISTS platform.notes_library (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('clause', 'wording', 'note')),
  business text NOT NULL CHECK (business IN ('emoro', 'emporo', 'both')),
  category text NOT NULL DEFAULT '',
  tags text[] NOT NULL DEFAULT '{}',
  title text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  source_notion_id text,
  active boolean NOT NULL DEFAULT true,
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS notes_library_source_notion_id
  ON platform.notes_library (source_notion_id)
  WHERE source_notion_id IS NOT NULL AND source_notion_id <> '';

CREATE TABLE IF NOT EXISTS platform.price_index (
  work_type text NOT NULL,
  business text NOT NULL DEFAULT 'both' CHECK (business IN ('emoro', 'emporo', 'both')),
  keywords text[] NOT NULL DEFAULT '{}',
  sample_count integer NOT NULL DEFAULT 0,
  avg_ex_gst numeric(12, 2),
  avg_inc_gst numeric(12, 2),
  min_amount numeric(12, 2),
  max_amount numeric(12, 2),
  median_amount numeric(12, 2),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (work_type, business)
);

INSERT INTO platform.notes_library (kind, business, category, tags, title, body, source_notion_id, active)
SELECT 'note', 'both', 'Bathroom leak / moisture', ARRAY['bathroom', 'leak', 'testing', 'moisture']::text[], 'Bathroom leak testing results', 'Testing results: Moisture readings, visual inspection, and leak testing were recorded at the time of attendance. These results describe the conditions found on that visit. They are not a guarantee that concealed areas, later weather, or later use will show the same readings.', 'seed:bathroom-testing', true
WHERE NOT EXISTS (SELECT 1 FROM platform.notes_library WHERE source_notion_id = 'seed:bathroom-testing');

INSERT INTO platform.notes_library (kind, business, category, tags, title, body, source_notion_id, active)
SELECT 'note', 'both', 'Bathroom leak / moisture', ARRAY['bathroom', 'moisture', 'historical', 'active']::text[], 'Historical and active moisture', 'Historical and active moisture: Staining, elevated readings, or damaged finishes can remain after a leak has stopped. This note records whether moisture appeared active at the time of inspection. Further opening-up, drying, or repair of concealed damage is excluded unless listed.', 'seed:bathroom-moisture', true
WHERE NOT EXISTS (SELECT 1 FROM platform.notes_library WHERE source_notion_id = 'seed:bathroom-moisture');

INSERT INTO platform.notes_library (kind, business, category, tags, title, body, source_notion_id, active)
SELECT 'note', 'both', 'Bathroom leak / moisture', ARRAY['bathroom', 'leak', 'scope', 'exclusion']::text[], 'Bathroom leak out of scope', 'Out of scope: This document covers only the bathroom leak and moisture items listed. Making good of surrounding finishes, cabinetry, flooring outside the listed area, and later investigation of a different leak source are excluded unless separately accepted.', 'seed:bathroom-scope', true
WHERE NOT EXISTS (SELECT 1 FROM platform.notes_library WHERE source_notion_id = 'seed:bathroom-scope');

INSERT INTO platform.notes_library (kind, business, category, tags, title, body, source_notion_id, active)
SELECT 'note', 'both', 'Bathroom leak / moisture', ARRAY['apartment', 'shared wall', 'common property', 'moisture']::text[], 'Apartment shared walls', 'Apartment shared walls: In an apartment, moisture can travel through shared walls, floors, or the lot above or beside this one. Work is limited to the areas listed inside this lot. Investigation or repair of neighbouring lots, common property, or the owners corporation is excluded unless listed. The customer or agent is responsible for any owners corporation notice.', 'seed:bathroom-apartment', true
WHERE NOT EXISTS (SELECT 1 FROM platform.notes_library WHERE source_notion_id = 'seed:bathroom-apartment');

INSERT INTO platform.notes_library (kind, business, category, tags, title, body, source_notion_id, active)
SELECT 'note', 'both', 'Bathroom leak / moisture', ARRAY['waterproofing', 'AS 3740', 'bathroom', 'shower']::text[], 'AS 3740 waterproofing', 'AS 3740 waterproofing: Where waterproofing is listed, it is limited to the wet-area surfaces described and is intended to meet AS 3740 for those areas. Waterproofing of adjoining rooms, existing membranes outside the listed area, and later damage from failed silicone or grout maintenance are excluded unless listed. Keep silicone and grout in good condition in line with the manufacturer''s guidance. This does not affect any right or consumer guarantee that cannot legally be excluded.', 'seed:bathroom-as3740', true
WHERE NOT EXISTS (SELECT 1 FROM platform.notes_library WHERE source_notion_id = 'seed:bathroom-as3740');

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Appliance supply & install (rangehood, oven, fridge)', 'both', ARRAY['appliance', 'rangehood', 'oven', 'fridge', 'dishwasher install']::text[], 4, 806.46, 887.10, 385.00, 1900.00, 470.41)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Dishwasher replacement', 'both', ARRAY['dishwasher']::text[], 1, 769.00, 845.90, 769.00, 769.00, 769.00)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Shower / bathroom rebuild (waterproofing + retile)', 'both', ARRAY['shower rebuild', 'bathroom rebuild', 'waterproof', 'retile', 'bathroom renovation']::text[], 5, 13948.95, 15343.84, 9750.00, 18636.36, 14363.64)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Shower base repair / fill', 'both', ARRAY['shower base', 'shower tray', 'shower leak']::text[], 4, 335.66, 369.23, 205.00, 518.82, 309.41)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Shower regrout / reseal / mould treatment', 'both', ARRAY['regrout', 'reseal', 'silicone', 'mould', 'mold', 'shower leak']::text[], 7, 704.52, 774.98, 297.95, 1337.50, 662.00)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Vanity replace / repair', 'both', ARRAY['vanity', 'basin cabinet']::text[], 4, 850.46, 935.50, 510.91, 1150.00, 870.45)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Cabinetry repair (hinges, drawers)', 'both', ARRAY['cabinet', 'hinge', 'drawer']::text[], 2, 732.13, 805.35, 504.00, 960.26, 732.13)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Decking repair / oiling', 'both', ARRAY['deck', 'decking', 'oiling']::text[], 2, 1066.64, 1173.30, 539.64, 1593.64, 1066.64)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Door / gate / lock hardware', 'both', ARRAY['door', 'gate', 'lock', 'latch', 'hardware']::text[], 17, 882.15, 970.36, 192.00, 6545.45, 315.20)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Flooring / trim repair', 'both', ARRAY['floor', 'flooring', 'carpet', 'trim', 'skirting board']::text[], 6, 549.24, 604.16, 230.91, 1625.00, 246.50)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Window & blinds (safety anchors, blinds, frames)', 'both', ARRAY['window', 'blind', 'curtain', 'anchor']::text[], 17, 312.06, 343.27, 90.91, 976.90, 290.91)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Blocked drain / sewer clearing', 'both', ARRAY['blocked drain', 'sewer', 'blockage']::text[], 1, 6800.00, 7480.00, 6800.00, 6800.00, 6800.00)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Stormwater / subgrade drainage works', 'both', ARRAY['stormwater', 'drainage', 'subgrade']::text[], 4, 2636.50, 2900.15, 250.00, 6200.00, 2048.00)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Exhaust fan / power outlet', 'both', ARRAY['exhaust fan', 'power outlet', 'powerpoint']::text[], 1, 150.00, 165.00, 150.00, 150.00, 150.00)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Fence repair / replacement', 'both', ARRAY['fence', 'fencing', 'paling']::text[], 3, 379.17, 417.09, 278.18, 556.36, 302.98)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Inspection / compliance check only', 'both', ARRAY['inspection', 'compliance', 'minimum standards']::text[], 2, 644.75, 709.23, 120.00, 1169.50, 644.75)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Multi-item repair bundle (mixed trades)', 'both', ARRAY['maintenance package', 'multi trade', 'handyman']::text[], 82, 1516.41, 1668.05, 136.36, 15450.00, 454.79)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Clothesline replacement', 'both', ARRAY['clothesline']::text[], 2, 900.00, 990.00, 900.00, 900.00, 900.00)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Gardening / tree trimming / rubbish removal', 'both', ARRAY['garden', 'tree', 'rubbish', 'green waste']::text[], 2, 512.73, 564.00, 500.00, 525.45, 512.73)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Eaves / external lining repair', 'both', ARRAY['eaves', 'external lining']::text[], 1, 462.50, 508.75, 462.50, 462.50, 462.50)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Plaster / skirting / ceiling / painting repairs', 'both', ARRAY['plaster', 'ceiling', 'painting', 'paint', 'skirting']::text[], 11, 550.09, 605.10, 163.64, 1272.22, 409.09)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Gas fitting / gas appliance (cooktop, heater, leak)', 'both', ARRAY['gas', 'cooktop', 'gas heater', 'gas leak']::text[], 8, 1079.09, 1187.00, 280.00, 2541.00, 807.00)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Hot water system - repair/service', 'both', ARRAY['hot water repair', 'hot water service', 'hot water leak']::text[], 6, 460.86, 506.95, 136.36, 669.09, 474.93)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Hot water system - replace/install', 'both', ARRAY['hot water replace', 'hot water install', 'hot water unit']::text[], 2, 2444.85, 2689.34, 2444.85, 2444.85, 2444.85)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Inspection / diagnosis (plumbing)', 'both', ARRAY['plumbing inspection', 'odour', 'leak investigation']::text[], 2, 296.00, 325.60, 285.00, 307.00, 296.00)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Leak / pipe / trap repair (general plumbing)', 'both', ARRAY['leak', 'pipe', 'trap', 'plumbing leak']::text[], 12, 1088.13, 1196.94, 163.64, 7200.00, 438.62)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('New-build plumbing & drainage package', 'both', ARRAY['new build plumbing', 'rough in', 'fit off']::text[], 5, 18792.73, 20672.00, 8863.64, 35800.00, 17800.00)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Tap / mixer - repair or replace', 'both', ARRAY['tap', 'mixer', 'washer', 'dripping tap']::text[], 9, 263.29, 289.62, 181.00, 363.64, 272.25)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Toilet repair / replace', 'both', ARRAY['toilet', 'cistern']::text[], 3, 430.70, 473.78, 326.06, 618.00, 348.05)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Gutter / roof repair or clean', 'both', ARRAY['gutter', 'roof', 'downpipe']::text[], 2, 534.87, 588.35, 297.73, 772.00, 534.87)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Roof / subfloor ventilation', 'both', ARRAY['roof vent', 'subfloor vent', 'ventilation']::text[], 1, 954.55, 1050.00, 954.55, 954.55, 954.55)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Brick / masonry restoration', 'both', ARRAY['brick', 'masonry']::text[], 1, 227.27, 250.00, 227.27, 227.27, 227.27)
ON CONFLICT (work_type, business) DO NOTHING;

INSERT INTO platform.price_index (work_type, business, keywords, sample_count, avg_ex_gst, avg_inc_gst, min_amount, max_amount, median_amount)
VALUES ('Tiling / paving / concrete', 'both', ARRAY['tile', 'tiling', 'paving', 'concrete']::text[], 3, 1467.49, 1614.24, 222.48, 2250.00, 1930.00)
ON CONFLICT (work_type, business) DO NOTHING;
