-- Staff plumbing drawings. New tables only. Existing jobs and reports are not changed.

CREATE TABLE IF NOT EXISTS staff_drawings (
  id text PRIMARY KEY,
  title text NOT NULL,
  owner_email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE INDEX IF NOT EXISTS staff_drawings_owner ON staff_drawings (owner_email, updated_at DESC);

CREATE TABLE IF NOT EXISTS staff_drawing_versions (
  id text PRIMARY KEY,
  drawing_id text NOT NULL REFERENCES staff_drawings (id),
  saved_at timestamptz NOT NULL DEFAULT now(),
  payload text NOT NULL
);

CREATE INDEX IF NOT EXISTS staff_drawing_versions_lookup ON staff_drawing_versions (drawing_id, saved_at DESC);
