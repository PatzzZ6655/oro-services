-- Plan images are stored once. Versions keep geometry and a hash, not another copy of the image.
-- New table and new columns on the drawing tables only.

CREATE TABLE IF NOT EXISTS staff_drawing_images (
  hash text PRIMARY KEY,
  content text NOT NULL,
  byte_size integer NOT NULL
);

ALTER TABLE staff_drawings ADD COLUMN IF NOT EXISTS body text;
ALTER TABLE staff_drawings ADD COLUMN IF NOT EXISTS image_gf text;
ALTER TABLE staff_drawings ADD COLUMN IF NOT EXISTS image_ff text;
ALTER TABLE staff_drawings ADD COLUMN IF NOT EXISTS geometry_hash text;
ALTER TABLE staff_drawings ADD COLUMN IF NOT EXISTS version_at timestamptz;

ALTER TABLE staff_drawing_versions ADD COLUMN IF NOT EXISTS body text;
ALTER TABLE staff_drawing_versions ADD COLUMN IF NOT EXISTS image_gf text;
ALTER TABLE staff_drawing_versions ADD COLUMN IF NOT EXISTS image_ff text;
ALTER TABLE staff_drawing_versions ADD COLUMN IF NOT EXISTS geometry_hash text;
