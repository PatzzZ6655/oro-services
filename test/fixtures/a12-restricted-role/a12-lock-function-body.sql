SELECT j.notion_id,j.business,j.status,j.status_raw,j.edited_at,j.address,j.work_order_number,j.email_thread_id
FROM platform.jobs j
WHERE p_business IN ('emoro','emporo') AND j.business=p_business AND j.notion_id=p_job_id
AND coalesce(j.inactive,false)=false
AND ((j.wf_phase='legacy' AND j.wf_org IS NULL) OR (j.wf_phase='active' AND j.wf_org='oro'))
FOR SHARE OF j
