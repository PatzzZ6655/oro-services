-- Additive candidate for a later separately approved exact-target install.
-- No rate seed, business write, existing table alteration, or deployment hook.
DO $$ DECLARE
 isolated_target boolean := (current_database() ~ '^a2_[a-f0-9]{32}$' AND host(inet_server_addr()) IN ('127.0.0.1','::1')
     AND COALESCE(current_setting('neon.branch_id',true),'')=''
     AND COALESCE(current_setting('neon.project_id',true),'')=''
     AND COALESCE(current_setting('neon.endpoint_id',true),'')='') IS TRUE;
 exact_target boolean := (current_database()='neondb'
    AND current_setting('neon.project_id',true)='holy-heart-67062063'
    AND current_setting('neon.branch_id',true)='br-soft-paper-a7pdzxfd'
    AND current_setting('neon.endpoint_id',true)='ep-floral-hill-a7fyjkwf') IS TRUE;
BEGIN
 IF isolated_target AND current_setting('oro.service_library_isolated_approved',true)='1' THEN
   NULL;
 ELSIF exact_target AND current_setting('oro.service_library_apply_approved',true)='1' THEN
   IF NOT EXISTS(SELECT 1 FROM platform.schema_migrations WHERE migration_id='076_job_report_field_drafts.sql' AND checksum='090d9f98adf05c8543cec935d2780cb7bcf3958912eb744bc2cbd5ea8f649a1d') OR to_regclass('platform.job_report_drafts') IS NULL THEN
     RAISE EXCEPTION 'Service library requires exact registered 076 field draft schema';
   END IF;
 ELSE RAISE EXCEPTION 'Service library candidate is isolated-only or requires exact approved production admission'; END IF;
 IF to_regclass('platform.service_catalogue') IS NOT NULL OR to_regprocedure('platform.service_library_append_guard()') IS NOT NULL OR to_regprocedure('platform.service_library_immutable()') IS NOT NULL OR EXISTS(SELECT 1 FROM platform.schema_migrations WHERE migration_id IN ('055_service_catalogue.sql','077_service_price_library.sql')) THEN
   RAISE EXCEPTION 'Existing catalogue requires explicit reconciliation';
 END IF;
END $$;

CREATE TABLE platform.service_catalogue (
 org_id text NOT NULL CHECK(char_length(org_id) BETWEEN 1 AND 160),
 service_id text NOT NULL CHECK(service_id ~ '^[a-z0-9][a-z0-9_-]{1,127}$'),
 version integer NOT NULL CHECK(version BETWEEN 1 AND 2147483646),
 effective_from date NOT NULL,
 service_name text NOT NULL CHECK(char_length(trim(service_name)) BETWEEN 1 AND 200),
 aliases text[] NOT NULL DEFAULT '{}' CHECK(cardinality(aliases)<=50),
 catalogue_brand text NOT NULL CHECK(catalogue_brand IN ('emoro','emporo')),
 trade_category text NOT NULL CHECK(trade_category IN ('plumbing','handyman','specialist_partner')),
 active boolean NOT NULL,
 public_visible boolean NOT NULL,
 rate_spec jsonb NOT NULL CHECK(jsonb_typeof(rate_spec)='object' AND octet_length(rate_spec::text)<=25000),
 source_ref text NOT NULL CHECK(char_length(trim(source_ref)) BETWEEN 1 AND 500),
 approved_by text NOT NULL CHECK(char_length(trim(approved_by)) BETWEEN 1 AND 320),
 approval_ref text NOT NULL CHECK(char_length(trim(approval_ref)) BETWEEN 1 AND 160),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CONSTRAINT service_library_pk PRIMARY KEY(org_id,service_id,version),
 CONSTRAINT service_library_effective UNIQUE(org_id,service_id,effective_from,version),
 CONSTRAINT service_library_rate_kind CHECK ((rate_spec->>'kind' IN ('timed','quantity','indicative','quote_required')) IS TRUE),
 CONSTRAINT service_library_public_approved CHECK (NOT public_visible OR (active AND rate_spec->>'kind'<>'quote_required'))
);
CREATE INDEX service_library_lookup ON platform.service_catalogue(org_id,service_id,effective_from DESC, version DESC);
CREATE FUNCTION platform.service_library_append_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE latest platform.service_catalogue%ROWTYPE;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(NEW.org_id||':'||NEW.service_id,0));
 SELECT * INTO latest FROM platform.service_catalogue WHERE org_id=NEW.org_id AND service_id=NEW.service_id ORDER BY version DESC LIMIT 1;
 IF FOUND THEN
   IF NEW.version<>latest.version+1 OR NEW.effective_from<latest.effective_from
      OR NEW.catalogue_brand<>latest.catalogue_brand OR NEW.trade_category<>latest.trade_category THEN
     RAISE EXCEPTION 'Invalid version, effective date or immutable service identity';
   END IF;
 ELSIF NEW.version<>1 THEN RAISE EXCEPTION 'First service version must be 1'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER service_library_append BEFORE INSERT ON platform.service_catalogue FOR EACH ROW EXECUTE FUNCTION platform.service_library_append_guard();
CREATE FUNCTION platform.service_library_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Service rates are append-only. Publish a new version instead'; END $$;
CREATE TRIGGER service_library_immutable BEFORE UPDATE OR DELETE ON platform.service_catalogue FOR EACH ROW EXECUTE FUNCTION platform.service_library_immutable();
CREATE TRIGGER service_library_no_truncate BEFORE TRUNCATE ON platform.service_catalogue FOR EACH STATEMENT EXECUTE FUNCTION platform.service_library_immutable();
