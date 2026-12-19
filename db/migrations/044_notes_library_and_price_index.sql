-- Own notes library.
-- Additive only. Apply on br-soft-paper-a7pdzxfd, never production.
-- Existing Notion libraries stay in place. This file does not change templates or /terms.
-- Price reference stats live in 045_price_reference_stats.sql so migration 025's
-- platform.price_index billing table is left untouched.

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

