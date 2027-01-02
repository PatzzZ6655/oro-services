-- DISPOSABLE FIXTURE ONLY: production installation needs explicit exact target and approve.
CREATE POLICY a12_oro_jobs_read ON platform.jobs FOR SELECT TO oro_a12_runtime
 USING (business IN ('emoro','emporo') AND ((wf_phase='legacy' AND wf_org IS NULL) OR wf_org='oro'));
CREATE POLICY a12_oro_visits_read ON platform.job_visits FOR SELECT TO oro_a12_runtime
 USING (EXISTS (SELECT 1 FROM platform.jobs j WHERE j.notion_id=job_visits.job_id
 AND ((job_visits.wf_org IS NULL AND job_visits.wf_business IS NULL) OR (job_visits.wf_org='oro' AND job_visits.wf_business=j.business AND j.wf_org='oro'))));
CREATE POLICY a12_oro_lock_read ON platform.jobs FOR SELECT TO oro_a12_lock_owner
 USING (business IN ('emoro','emporo') AND NOT coalesce(inactive,false) AND ((wf_phase='legacy' AND wf_org IS NULL) OR (wf_phase='active' AND wf_org='oro')));
CREATE POLICY a12_oro_lock_only ON platform.jobs FOR UPDATE TO oro_a12_lock_owner
 USING (business IN ('emoro','emporo') AND NOT coalesce(inactive,false) AND ((wf_phase='legacy' AND wf_org IS NULL) OR (wf_phase='active' AND wf_org='oro')))
 WITH CHECK (false);
