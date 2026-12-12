-- Child jobs point at a parent on the copy database only. Notion is not changed.
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS parent_job_id text;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS neighbour_involved boolean NOT NULL DEFAULT false;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS job_type text;
ALTER TABLE platform.jobs ADD COLUMN IF NOT EXISTS access_mode text;
