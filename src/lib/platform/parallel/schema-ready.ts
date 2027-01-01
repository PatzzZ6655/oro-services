import type {Query} from "@/lib/jobs/queries";
import {neonOnlyOn} from "@/lib/platform/cutover/flags";

/** Frozen read-only schema contract from the 19 historical runtime migration files.
 * This checks existing compatibility; it does not create, repair or migrate data. */
export const legacyRuntimeColumns = {
  "automation_runs": ["actions","automation_id","compare_report","errors","id","inputs","mode","payloads","started_at"],
  "automations": ["created_at","definition","hook_prefix","id","make_scenario_id","name","schedule"],
  "contacts": ["business","copied_at","email","name","notion_created_at","notion_id","phone","role"],
  "documents": ["business","copied_at","external_id","id","label","parent_id","parent_kind","url"],
  "feedback": ["address","business","comment","follow_plan","follow_state","id","job_id","quote_state","received_at","stars","token_hash"],
  "invoice_audit": ["action","actor","at","id","number","reason"],
  "invoice_sequences": ["business","next_credit","next_invoice"],
  "invoice_versions": ["amount","bas_reported","business","created_at","job_id","kind","number","paid","reason","revision"],
  "invoices": ["amount_ex_gst","business","copied_at","customer_id","invoice_number","invoice_type","issue_date","job_id","notion_created_at","notion_id","paid_date","pm_email","property_id","reminder_send","status"],
  "job_contacts": ["contact_id","job_id","role"],
  "job_edits": ["action","actor","after_text","at","before_text","business","id","job_id","reason"],
  "job_files": ["body","created_at","id","job_id","kind","mime_type"],
  "job_tenants": ["business","email","id","job_id","name","phone"],
  "job_visits": ["event_id","id","job_id","place","position","visit_date","visit_time"],
  "jobs": ["address","address_url","amount_ex_gst","business","completed_at","contact_party","contact_state","copied_at","customer_id","departed_at","description","detail_area","detail_time","detail_visits","edited_at","email_msg_id","email_thread_id","emergency","first_booking_sms_at","follow_alert_at","follow_email_state","google_calendar_event_id","intro_email_status","key_collect_date","key_collect_event_id","key_collect_time","key_email_status","key_pickup_on","key_return_date","key_return_event_id","key_return_time","keys_returned","keys_returned_at","last_schedule_emailed","needs_follow_up","neighbour_contacted","neighbour_contacted_at","notion_created_at","notion_id","priority","property_id","reminder_chase_id","reminder_pause_status","reminder_paused_at","reminder_status_at_pause","rework","schedule_contact_name","schedule_contact_phone","schedule_recipient","scheduled_at","scheduled_email_send","scheduled_end","status","status_main","status_raw","status_sub","title","total_cost_inc_gst","waiting_calendar_plan","waiting_event_id","waiting_follow_date","waiting_follow_time","waiting_reminded_at"],
  "parallel_reports": ["at","detail","id","kind","summary"],
  "pat_alert_seed": ["id","seeded_at"],
  "properties": ["address","business","copied_at","notion_created_at","notion_id"],
  "quotes": ["business","copied_at","customer_id","issue_date","job_id","note","notion_created_at","notion_id","option_a_max","option_a_min","option_b_max","option_b_min","pricing_type","property_id","quote_number","quoted_amount_ex_gst","selected_option","status"],
  "telegram_callbacks": ["created_at","id","job_id"],
  "tenant_chases": ["address","all_day","asked_at","booked_start","brand","business","calendar_event_id","calendar_plan","flow","id","intended_status","job_id","next_status","party_email","phone","pm_email","recorded_at","reminded_at","status_snapshot","step","stopped_at","subject","tenant_name","thread_id","when_date","when_time"],
  "visit_alerts": ["alerted_at","alerted_start","job_id","visit_key"],
  "warranties": ["aftercare_stage","business","copied_at","job_id","last_aftercare_completed","notion_created_at","notion_id","start_date","status","warranty_number"]
} as const;
export const legacyRuntimeIndexes = {"job_visits_job":"job_visits","platform_automation_runs_lookup":"automation_runs","platform_contacts_business":"contacts","platform_documents_parent":"documents","platform_invoices_business":"invoices","platform_jobs_business":"jobs","platform_properties_business":"properties","platform_quotes_business":"quotes","platform_warranties_business":"warranties"} as const;
export const runtimeContracts = {
  platform: {"indexes":{"platform_contacts_business":"contacts","platform_documents_parent":"documents","platform_invoices_business":"invoices","platform_jobs_business":"jobs","platform_properties_business":"properties","platform_quotes_business":"quotes","platform_warranties_business":"warranties"},"tables":{"contacts":["business","copied_at","email","name","notion_created_at","notion_id","phone","role"],"documents":["business","copied_at","external_id","id","label","parent_id","parent_kind","url"],"invoices":["amount_ex_gst","business","copied_at","customer_id","invoice_number","invoice_type","issue_date","job_id","notion_created_at","notion_id","paid_date","property_id","status"],"job_contacts":["contact_id","job_id","role"],"jobs":["address_url","business","completed_at","contact_state","copied_at","customer_id","departed_at","description","key_email_status","key_pickup_on","keys_returned","keys_returned_at","neighbour_contacted","neighbour_contacted_at","notion_created_at","notion_id","priority","property_id","rework","scheduled_at","status","title","total_cost_inc_gst"],"properties":["address","business","copied_at","notion_created_at","notion_id"],"quotes":["business","copied_at","customer_id","issue_date","job_id","note","notion_created_at","notion_id","option_a_max","option_a_min","option_b_max","option_b_min","pricing_type","property_id","quote_number","quoted_amount_ex_gst","selected_option","status"],"warranties":["aftercare_stage","business","copied_at","job_id","last_aftercare_completed","notion_created_at","notion_id","start_date","status","warranty_number"]}},
  shadowFields: {"indexes":{},"tables":{"invoices":["pm_email","reminder_send"],"jobs":["contact_party","email_thread_id","emergency","google_calendar_event_id","intro_email_status","schedule_contact_name","schedule_contact_phone","schedule_recipient","scheduled_email_send","scheduled_end"]}},
  automations: {"indexes":{"platform_automation_runs_lookup":"automation_runs"},"tables":{"automation_runs":["actions","automation_id","compare_report","errors","id","inputs","mode","payloads","started_at"],"automations":["created_at","definition","hook_prefix","id","make_scenario_id","name","schedule"],"invoices":["pm_email","reminder_send"],"jobs":["email_thread_id","google_calendar_event_id","intro_email_status","schedule_contact_name","schedule_contact_phone","schedule_recipient","scheduled_email_send","scheduled_end"]}},
  visitFor: {"indexes":{"job_visits_job":"job_visits"},"tables":{"job_visits":["audience","event_id","id","job_id","mention_tenant","neighbour_email","place","position","visit_date","visit_time"]}},
  openDeparture: {"indexes":{},"tables":{"departures":["departed_at","job_id","notion_visit_id","result_text","visit_number"],"jobs":["depart_skipped_at","photo_skipped_at"],"leaves":["job_id","left_at","outcome","result_text","visit_id"]}},
  depart: {"indexes":{},"tables":{"departures":["departed_at","job_id","notion_visit_id","result_text","visit_number"]}},
  leave: {"indexes":{},"tables":{"leaves":["job_id","left_at","outcome","photo_links","result_text","visit_id"]}},
  departReminder: {"indexes":{},"tables":{"depart_reminders":["alerted_start","job_id","visit_key"]}},
  dismiss: {"indexes":{},"tables":{"missed_step_dismissals":["dismissed_at","job_id","kind","occurrence"]}},
  aftercare: {"indexes":{},"tables":{"missed_step_alerts":["alerted_on","job_id","kind"]}},
  mute: {"indexes":{},"tables":{"contact_mutes":["job_id","kind","muted_at","value"],"intro_bounces":["alerted_at","bounced_at","business","cleared_at","detail","job_id","recipient","status_code"]}},
  backup: {"indexes":{"notion_backup_outbox_key":"notion_backup_outbox:unique","notion_backup_outbox_pending":"notion_backup_outbox"},"tables":{"notion_backup_outbox":["attempts","backed_up_at","business","created_at","id","idempotency_key","kind","last_error","notion_id","payload","status","updated_at"]}},
  intro: {"indexes":{},"tables":{"intro_emails":["body","business","html","job_id","message_id","native_source","payload","queued_at","sent_at","status","subject","to_address"]}},
  firstBooking: {"indexes":{},"tables":{"jobs":["first_booking_sms_at"]}},
  jobLink: {"indexes":{},"tables":{"jobs":["access_mode","job_type","neighbour_involved","parent_job_id"]}},
  stepLog: {"indexes":{"job_step_log_job_idx":"job_step_log","job_step_log_job_step_idx":"job_step_log"},"tables":{"job_step_log":["appointment_at","business","checklist_json","contact_id","contact_label","deleted_at","id","job_id","note","outcome","recorded_at","source","step_key"],"jobs":["keys_collected_at"]}},
  stepMarks: {"indexes":{},"tables":{"jobs":["book_skipped_at","depart_skipped_at","intro_skipped_at","photo_skipped_at","quote_skipped_at","sms_skipped_at"]}},
  library: {"indexes":{"notes_library_source_notion_id":"notes_library:unique"},"tables":{"notes_library":["active","body","business","category","created_at","id","kind","meta","source_notion_id","tags","title","updated_at"],"price_reference_stats":["avg_ex_gst","avg_inc_gst","business","keywords","max_amount","median_amount","min_amount","sample_count","updated_at","work_type"]}},
  completion: {"indexes":{},"tables":{"completion_emails":["business","html","job_id","message_id","queued_at","sent_at","status","subject","to_address"]}},
  pmReview: {"indexes":{},"tables":{"pm_review_emails":["body","business","comment","handled_at","job_id","kind","phone","queued_at","reminded_at","reply_to","score","sent_at","status","subject","to_address"]}},
  status: {"indexes":{},"tables":{"status_edits":["actor","at","business","from_status","id","job_id","to_status"]}},
  driveGrant: {"indexes":{},"tables":{"drive_grant":["connected_at","email","id","refresh_token"]}},
  jobDelete: {"indexes":{},"tables":{"jobs":["business","edited_at","inactive","native_source","notion_created_at","notion_id"]}},
  followUp: {"indexes":{},"tables":{"jobs":["address","follow_alert_at","follow_email_state","needs_follow_up"],"telegram_callbacks":["created_at","id","job_id"]}},
  feedback: {"indexes":{"platform_feedback_job_uidx":"feedback:unique"},"tables":{"feedback":["address","business","comment","follow_plan","follow_state","id","job_id","outcome","quote_state","received_at","score","stars","token_hash"]}},
  shadowRecord: {"indexes":{},"tables":{"job_edits":["action","actor","after_text","at","before_text","business","id","job_id","reason"],"job_tenants":["business","email","id","job_id","name","phone"],"jobs":["address","amount_ex_gst","contact_party","edited_at","email_msg_id","emergency","last_schedule_emailed","needs_follow_up","status_main","status_raw","status_sub"]}},
  docAmount: {"indexes":{},"tables":{"document_amount_cache":["amount_ex","amount_inc","amount_note","checked_at","file_id","modified_time","source"]}},
  todayDiff: {"indexes":{},"tables":{"today_diffs":["address","at","business","day","id","job_id","kind","make_value","native_value"]}},
  invoiceVersions: {"indexes":{},"tables":{"invoice_audit":["action","actor","at","id","number","reason"],"invoice_sequences":["business","next_credit","next_invoice"],"invoice_versions":["amount","bas_reported","business","created_at","job_id","kind","number","paid","reason","revision"]}}
} as const;
export const legacyRuntimeSchemaSql = `WITH required_columns AS (
 SELECT t.key AS table_name, c.value AS column_name FROM jsonb_each($1::jsonb) t CROSS JOIN LATERAL jsonb_array_elements_text(t.value) c
), required_indexes AS (SELECT key AS index_name,split_part(value,':',1) AS table_name,split_part(value,':',2)='unique' AS unique_required FROM jsonb_each_text($2::jsonb)),
missing_columns AS (
 SELECT r.table_name||'.'||r.column_name item FROM required_columns r WHERE NOT EXISTS(
  SELECT 1 FROM pg_catalog.pg_namespace n JOIN pg_catalog.pg_class t ON t.relnamespace=n.oid JOIN pg_catalog.pg_attribute a ON a.attrelid=t.oid
  WHERE n.nspname='platform' AND t.relname=r.table_name AND t.relkind IN('r','p') AND a.attname=r.column_name AND a.attnum>0 AND NOT a.attisdropped)
),missing_indexes AS (
 SELECT r.index_name item FROM required_indexes r WHERE NOT EXISTS(
 SELECT 1 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class t ON t.oid=i.indrelid JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace JOIN pg_catalog.pg_class x ON x.oid=i.indexrelid
 WHERE n.nspname='platform' AND t.relname=r.table_name AND x.relname=r.index_name AND i.indisvalid AND i.indisready AND (NOT r.unique_required OR i.indisunique))
)
SELECT COALESCE((SELECT jsonb_agg(item ORDER BY item) FROM missing_columns),'[]'::jsonb) AS missing_columns,
 COALESCE((SELECT jsonb_agg(item ORDER BY item) FROM missing_indexes),'[]'::jsonb) AS missing_indexes,
 (SELECT pg_catalog.format_type(a.atttypid,a.atttypmod) FROM pg_catalog.pg_attribute a WHERE a.attrelid=to_regclass('platform.invoice_versions') AND a.attname='amount' AND a.attnum>0 AND NOT a.attisdropped) AS invoice_amount_type,
 (SELECT pg_catalog.pg_get_expr(d.adbin,d.adrelid) FROM pg_catalog.pg_attrdef d JOIN pg_catalog.pg_attribute a ON a.attrelid=d.adrelid AND a.attnum=d.adnum WHERE d.adrelid=to_regclass('platform.invoice_audit') AND a.attname='id') AS audit_id_default`;
export const legacyRuntimeSeedSql = `SELECT EXISTS(SELECT 1 FROM platform.invoice_sequences WHERE business='emoro' AND next_invoice>=170 AND next_credit>=1) AND EXISTS(SELECT 1 FROM platform.invoice_sequences WHERE business='emporo' AND next_invoice>=138 AND next_credit>=1) AS ready`;
type SchemaProbe={missing_columns:unknown;missing_indexes:unknown;invoice_amount_type:unknown;audit_id_default:unknown};
export async function assertLegacyRuntimeSchema(query:Query):Promise<void>{
 const rows=await query<SchemaProbe>(legacyRuntimeSchemaSql,[JSON.stringify(legacyRuntimeColumns),JSON.stringify(legacyRuntimeIndexes)]);
 const shape=rows[0];
 if(rows.length!==1||!shape||!Array.isArray(shape.missing_columns)||!Array.isArray(shape.missing_indexes))throw Error("Platform schema cannot be verified. No changes applied.");
 if(shape.missing_columns.length||shape.missing_indexes.length||shape.invoice_amount_type!=="numeric(12,2)"||typeof shape.audit_id_default!=="string"||!/gen_random_uuid\(\)/.test(shape.audit_id_default))
  throw Error("Platform schema is missing or incompatible. Reviewed maintenance required; runtime does not alter it.");
 const seeds=await query<{ready:boolean}>(legacyRuntimeSeedSql);
 if(seeds.length!==1||seeds[0]?.ready!==true)throw Error("Invoice numbering seeds are unavailable. Reviewed maintenance required.");
}

export type RuntimeSchemaGroup=keyof typeof runtimeContracts;
export async function assertRuntimeSchemaGroup(query:Query,group:RuntimeSchemaGroup):Promise<void>{
 const contract=runtimeContracts[group];
 const rows=await query<SchemaProbe>(legacyRuntimeSchemaSql,[JSON.stringify(contract.tables),JSON.stringify(contract.indexes)]);
 const shape=rows[0];
 if(rows.length!==1||!shape||!Array.isArray(shape.missing_columns)||!Array.isArray(shape.missing_indexes)||shape.missing_columns.length||shape.missing_indexes.length)
  throw Error("Platform schema is not ready for "+group+". Reviewed maintenance required.");
 if(group==="invoiceVersions"&&(shape.invoice_amount_type!=="numeric(12,2)"||typeof shape.audit_id_default!=="string"||!/gen_random_uuid\(\)/.test(shape.audit_id_default)))throw Error("Invoice schema not ready.");
}
/** In authoritative mode, routine operations check provisioned schema rather
 * than performing DDL or replaying seed DML. Legacy bootstrap remains isolated to
 * the prior mode; a missing schema never silently triggers a production repair. */
export async function runtimeSchemaVerified(query:Query,group:RuntimeSchemaGroup):Promise<boolean>{
 if(!neonOnlyOn())return false;
 await assertRuntimeSchemaGroup(query,group);
 return true;
}
