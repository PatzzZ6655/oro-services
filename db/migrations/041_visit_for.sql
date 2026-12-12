-- Who a visit is for. Tenants stay on the job. Additive only.

ALTER TABLE platform.job_visits ADD COLUMN IF NOT EXISTS audience text NOT NULL DEFAULT 'tenant';
ALTER TABLE platform.job_visits ADD COLUMN IF NOT EXISTS neighbour_email text NOT NULL DEFAULT '';
ALTER TABLE platform.job_visits ADD COLUMN IF NOT EXISTS mention_tenant boolean NOT NULL DEFAULT false;
