-- N2 isolated candidate only. Not a production migration.
CREATE TABLE platform.job_source_authority (
  job_id text PRIMARY KEY CHECK(job_id ~ '^[0-9a-f]{32}$'),
  business text NOT NULL CHECK(business IN ('emoro','emporo')),
  phase text NOT NULL CHECK(phase IN ('prepared','hold','promoted')),
  revision integer NOT NULL CHECK(revision>0),
  evidence_sha256 text NOT NULL CHECK(evidence_sha256 ~ '^[0-9a-f]{64}$'),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(job_id,business)
);
CREATE TABLE platform.job_source_alias (
  alias_id text PRIMARY KEY CHECK(alias_id ~ '^[0-9a-f]{32}$'),
  job_id text NOT NULL,
  business text NOT NULL,
  FOREIGN KEY(job_id,business) REFERENCES platform.job_source_authority(job_id,business)
);
CREATE TABLE platform.job_source_authority_audit (
  job_id text NOT NULL,
  revision integer NOT NULL CHECK(revision>0),
  business text NOT NULL CHECK(business IN ('emoro','emporo')),
  from_phase text,
  to_phase text NOT NULL CHECK(to_phase IN ('prepared','hold','promoted')),
  evidence_sha256 text NOT NULL CHECK(evidence_sha256 ~ '^[0-9a-f]{64}$'),
  approval_ref text NOT NULL CHECK(length(trim(approval_ref))>0),
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(job_id,revision),
  FOREIGN KEY(job_id,business) REFERENCES platform.job_source_authority(job_id,business)
);
CREATE FUNCTION platform.n2_protect_authority() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'N2 authority delete prohibited'; END IF;
 IF OLD.job_id<>NEW.job_id OR OLD.business<>NEW.business OR NEW.revision<>OLD.revision+1 OR
    (OLD.phase='promoted' AND NEW.phase<>'promoted') OR OLD.phase=NEW.phase
 THEN RAISE EXCEPTION 'N2 invalid authority transition'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER n2_protect_authority BEFORE UPDATE OR DELETE ON platform.job_source_authority FOR EACH ROW EXECUTE FUNCTION platform.n2_protect_authority();
CREATE FUNCTION platform.n2_immutable_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'N2 immutable alias/audit'; END $$;
CREATE TRIGGER n2_immutable_alias BEFORE UPDATE OR DELETE ON platform.job_source_alias FOR EACH ROW EXECUTE FUNCTION platform.n2_immutable_history();
CREATE TRIGGER n2_immutable_audit BEFORE UPDATE OR DELETE ON platform.job_source_authority_audit FOR EACH ROW EXECUTE FUNCTION platform.n2_immutable_history();
-- Archival event provenance is durable and independent of the authority phase.
-- Until rescheduling is separately implemented and approved, held jobs cannot
-- mutate appointments, even while their job data remains in legacy mode.
CREATE TABLE platform.job_calendar_historical_holds (
 job_id text PRIMARY KEY CHECK(job_id ~ '^[0-9a-f]{32}$'),
 original_business text NOT NULL CHECK(original_business IN ('emoro','emporo')),
 current_business text NOT NULL CHECK(current_business IN ('emoro','emporo') AND current_business<>original_business),
 event_id text NOT NULL UNIQUE CHECK(length(trim(event_id))>0),
 ended_at timestamptz NOT NULL,
 attendee_count integer NOT NULL CHECK(attendee_count=0),
 evidence_sha256 text NOT NULL CHECK(evidence_sha256 ~ '^[0-9a-f]{64}$')
);
CREATE TRIGGER n2_immutable_historical_event BEFORE UPDATE OR DELETE ON platform.job_calendar_historical_holds FOR EACH ROW EXECUTE FUNCTION platform.n2_immutable_history();
