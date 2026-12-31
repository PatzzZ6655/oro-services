import type {Query} from "@/lib/jobs/queries";
export const FIELD_DRAFT_MIGRATION="076_job_report_field_drafts.sql";
export const FIELD_DRAFT_MIGRATION_SHA256="090d9f98adf05c8543cec935d2780cb7bcf3958912eb744bc2cbd5ea8f649a1d";
export type FieldDraftSchemaStatus="absent"|"ready"|"partial";
export async function fieldDraftSchemaStatus(query:Query):Promise<FieldDraftSchemaStatus>{
 try{
  const probe=await query<{table_present:boolean;ledger_present:boolean}>("SELECT to_regclass('platform.job_report_drafts') IS NOT NULL AS table_present,to_regclass('platform.schema_migrations') IS NOT NULL AS ledger_present");
  if(probe.length!==1||typeof probe[0].table_present!=="boolean"||typeof probe[0].ledger_present!=="boolean")return "partial";
  const ledger=probe[0].ledger_present?await query<{checksum:string}>("SELECT checksum FROM platform.schema_migrations WHERE migration_id=$1",[FIELD_DRAFT_MIGRATION]):[];
  if(!probe[0].table_present&&ledger.length===0)return "absent";
  if(!probe[0].table_present||ledger.length!==1||ledger[0].checksum!==FIELD_DRAFT_MIGRATION_SHA256)return "partial";
  const columns=await query<{column_name:string;data_type:string;is_nullable:string}>("SELECT column_name,data_type,is_nullable FROM information_schema.columns WHERE table_schema='platform' AND table_name='job_report_drafts'");
  const expected={org_id:"text",business:"text",job_id:"text",attendance_date:"date",revision:"integer",draft_json:"jsonb",created_at:"timestamp with time zone",updated_at:"timestamp with time zone",updated_by:"text"} as const;
  if(columns.length!==Object.keys(expected).length||!Object.entries(expected).every(([name,type])=>columns.some(column=>column.column_name===name&&column.data_type===type&&column.is_nullable==="NO")))return "partial";
  const constraints=await query<{name:string;kind:string;definition:string;valid:boolean}>("SELECT conname name,contype kind,pg_get_constraintdef(oid) definition,convalidated valid FROM pg_constraint WHERE conrelid='platform.job_report_drafts'::regclass");
  const specs:[string,string,RegExp][]=[
   ["report_field_pk","p",/^PRIMARY KEY \(org_id, business, job_id, attendance_date\)$/],
   ["report_field_job_fk","f",/^FOREIGN KEY \(job_id\) REFERENCES platform\.jobs\(notion_id\) ON DELETE RESTRICT$/],
   ["report_field_org_check","c",/org_id.*=.*'oro'/],
   ["report_field_business_check","c",/business.*'emoro'.*'emporo'/],
   ["report_field_revision_check","c",/revision.*>= 1.*revision.*<= 2147483646/],
   ["report_field_payload_check","c",/jsonb_typeof\(draft_json\).*'object'.*octet_length.*250000/],
   ["report_field_actor_check","c",/char_length\(updated_by\).*>= 1.*char_length\(updated_by\).*<= 320/],
  ];
  if(!specs.every(([name,kind,pattern])=>constraints.some(c=>c.name===name&&c.kind===kind&&c.valid&&pattern.test(c.definition))))return "partial";
  const indexes=await query<{valid:boolean;ready:boolean}>("SELECT indisvalid valid,indisready ready FROM pg_index WHERE indrelid='platform.job_report_drafts'::regclass AND indisprimary");
  return indexes.length===1&&indexes[0].valid&&indexes[0].ready?"ready":"partial";
 }catch{return "partial"}
}
