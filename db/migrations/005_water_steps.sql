-- Staff water and gas checklists. New table only. Drawings and jobs are not changed.

CREATE TABLE IF NOT EXISTS staff_water_steps (
  id text PRIMARY KEY,
  owner_email text NOT NULL,
  address text NOT NULL,
  authority text NOT NULL,
  scenario text NOT NULL,
  body text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS staff_water_steps_owner ON staff_water_steps (owner_email, updated_at DESC);
