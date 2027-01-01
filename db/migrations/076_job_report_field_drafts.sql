-- Additive only. Explicit migration and feature-flag approval required.
-- This table holds incomplete, editable attendance drafts only. Formal PDFs
-- and invoice send history remain governed by existing attachment ledgers.
DO $$ BEGIN
 IF current_setting('oro.report_field_draft_apply_approved',true) IS DISTINCT FROM '1' THEN
  RAISE EXCEPTION 'Report field draft migration requires explicit transactional admission';
 END IF;
 IF NOT (
  (current_database()='neondb'
    AND current_setting('neon.project_id',true)='holy-heart-67062063'
    AND current_setting('neon.branch_id',true)='br-soft-paper-a7pdzxfd'
    AND current_setting('neon.endpoint_id',true)='ep-floral-hill-a7fyjkwf') IS TRUE
  OR (current_database() ~ '^a2_[a-f0-9]{32}$'
    AND host(inet_server_addr()) IN ('127.0.0.1','::1')
    AND coalesce(current_setting('neon.branch_id',true),'')=''
    AND coalesce(current_setting('neon.project_id',true),'')=''
    AND coalesce(current_setting('neon.endpoint_id',true),'')='') IS TRUE
 ) THEN RAISE EXCEPTION 'Report field draft migration target is not approved'; END IF;
 IF NOT EXISTS(SELECT 1 FROM platform.schema_migrations WHERE migration_id='074_n2_authority_registry.sql' AND checksum='74f8ad65214d1b7cfc5a4437b0909ad253e201c4ba6ef6d1b46774fcbb65780a') THEN
  RAISE EXCEPTION 'Report field draft migration requires the exact registered 074 migration';
 END IF;
 IF to_regclass('platform.job_report_drafts') IS NOT NULL OR EXISTS(SELECT 1 FROM platform.schema_migrations WHERE migration_id='076_job_report_field_drafts.sql') THEN
  RAISE EXCEPTION 'Report field draft migration already or partially exists; reconcile first';
 END IF;
END $$;

CREATE TABLE platform.job_report_drafts (
  org_id text NOT NULL CONSTRAINT report_field_org_check CHECK (org_id = 'oro'),
  business text NOT NULL CONSTRAINT report_field_business_check CHECK (business IN ('emoro', 'emporo')),
  job_id text NOT NULL CONSTRAINT report_field_job_fk REFERENCES platform.jobs(notion_id) ON DELETE RESTRICT,
  attendance_date date NOT NULL,
  revision integer NOT NULL DEFAULT 1 CONSTRAINT report_field_revision_check CHECK (revision BETWEEN 1 AND 2147483646),
  draft_json jsonb NOT NULL CONSTRAINT report_field_payload_check CHECK (jsonb_typeof(draft_json) = 'object' AND octet_length(draft_json::text) <= 250000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text NOT NULL CONSTRAINT report_field_actor_check CHECK (char_length(updated_by) BETWEEN 1 AND 320),
  CONSTRAINT report_field_pk PRIMARY KEY (org_id, business, job_id, attendance_date)
);
-- The primary key serves both date list and individual draft access.
