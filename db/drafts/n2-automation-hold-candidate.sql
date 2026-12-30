-- N2 offline durable exception ledger candidate only. This is not an applied
-- or numbered migration. Do not enable mixed authority while the actual
-- runtime fence, callers, independent review surface and tests are unfinished.
CREATE TABLE platform.job_source_automation_holds (
  hold_key text PRIMARY KEY CHECK(hold_key ~ '^[a-f0-9]{64}$'),
  job_id text NOT NULL CHECK(job_id ~ '^[a-f0-9]{32}$'),
  source_job_id text NOT NULL CHECK(source_job_id ~ '^[a-f0-9]{32}$'),
  business text NOT NULL CHECK(business IN ('emoro','emporo')),
  authority_revision integer NOT NULL CHECK(authority_revision>=0),
  authority_evidence_sha256 text NOT NULL CHECK(authority_evidence_sha256 ~ '^[a-f0-9]{64}$'),
  flow text NOT NULL CHECK(flow IN ('intro','completion','pm-review','low-score','chase','pre-visit','keys','quote-approved','depart-reminder','missed-steps','intro-bounce','feedback','warranty-reminder','invoice-reminder')),
  source_event_sha256 text NOT NULL CHECK(source_event_sha256 ~ '^[a-f0-9]{64}$'),
  due_at timestamptz,
  first_observed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX n2_hold_job ON platform.job_source_automation_holds (business, job_id, first_observed_at DESC);
CREATE INDEX n2_hold_review ON platform.job_source_automation_holds (first_observed_at DESC, hold_key);
-- No acknowledgement or automatic replay semantics. Evidence cannot be erased.
CREATE TRIGGER n2_holds_immutable BEFORE UPDATE OR DELETE ON platform.job_source_automation_holds
 FOR EACH ROW EXECUTE FUNCTION platform.n2_immutable_history();
CREATE TRIGGER n2_holds_no_truncate BEFORE TRUNCATE ON platform.job_source_automation_holds
 FOR EACH STATEMENT EXECUTE FUNCTION platform.n2_immutable_history();
