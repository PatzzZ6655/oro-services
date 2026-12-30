import "server-only";
import type {Query} from "@/lib/jobs/queries";
export const N2_MIGRATION_ID="074_n2_authority_registry.sql";
export const N2_MIGRATION_SHA256="74f8ad65214d1b7cfc5a4437b0909ad253e201c4ba6ef6d1b46774fcbb65780a";
export const N2_PREVIOUS_MIGRATION="073_a12_workbench_persistence.sql";
export const N2_PREVIOUS_SHA256="c17f4b473613a224927e15dda061f7d8d6ef009bf3b79972af8bafd89dcb8b53";
export const N2_WORKING_TARGET={db:"neondb",project:"holy-heart-67062063",branch:"br-soft-paper-a7pdzxfd",endpoint:"ep-floral-hill-a7fyjkwf"} as const;
export type N2DatabaseIdentity={db?:string|null;host?:string|null;branch?:string|null;project?:string|null;endpoint?:string|null};
export const n2WorkingIdentity=(r:N2DatabaseIdentity)=>r.db===N2_WORKING_TARGET.db&&r.project===N2_WORKING_TARGET.project&&r.branch===N2_WORKING_TARGET.branch&&r.endpoint===N2_WORKING_TARGET.endpoint;
export const n2LoopbackIdentity=(r:N2DatabaseIdentity)=>/^a2_[a-f0-9]{32}$/.test(r.db??"")&&["127.0.0.1","::1"].includes(r.host??"")&&!r.branch&&!r.project&&!r.endpoint;
export const N2_IDENTITY_SQL="current_database() db,host(inet_server_addr()) host,current_setting('neon.branch_id',true) branch,current_setting('neon.project_id',true) project,current_setting('neon.endpoint_id',true) endpoint";
export async function readN2DatabaseIdentity(query:Query):Promise<N2DatabaseIdentity>{
 const rows=await query<N2DatabaseIdentity>(`SELECT ${N2_IDENTITY_SQL}`);
 if(rows.length!==1)throw Error("N2 database identity unavailable");return rows[0]!;
}
const tables=["job_source_authority","job_source_alias","job_source_authority_audit","job_calendar_historical_holds","job_source_automation_holds"] as const;
const pk=["PRIMARY KEY (job_id)","PRIMARY KEY (alias_id)","PRIMARY KEY (job_id, revision)","PRIMARY KEY (job_id)","PRIMARY KEY (hold_key)"];
const columns=[6,3,8,7,10];
const triggers=[
 ["job_source_authority","n2_protect_authority","n2_protect_authority"],
 ["job_source_authority","n2_authority_no_truncate","n2_immutable_history"],
 ["job_source_alias","n2_immutable_alias","n2_immutable_history"],
 ["job_source_alias","n2_alias_no_truncate","n2_immutable_history"],
 ["job_source_authority_audit","n2_immutable_audit","n2_immutable_history"],
 ["job_source_authority_audit","n2_audit_no_truncate","n2_immutable_history"],
 ["job_calendar_historical_holds","n2_immutable_historical_event","n2_immutable_history"],
 ["job_calendar_historical_holds","n2_historical_no_truncate","n2_immutable_history"],
 ["job_source_automation_holds","n2_holds_immutable","n2_immutable_history"],
 ["job_source_automation_holds","n2_holds_no_truncate","n2_immutable_history"],
] as const;
export async function n2FormalSchemaReady(query:Query):Promise<boolean>{
 const ledger=await query<{migration_id:string;checksum:string}>("SELECT migration_id,checksum FROM platform.schema_migrations WHERE migration_id IN ($1,$2) OR migration_id ~ '^[0-9]+_n2_authority_registry[.]sql$'",[N2_PREVIOUS_MIGRATION,N2_MIGRATION_ID]);
 if(ledger.length!==2||!ledger.some(r=>r.migration_id===N2_MIGRATION_ID&&r.checksum===N2_MIGRATION_SHA256)||!ledger.some(r=>r.migration_id===N2_PREVIOUS_MIGRATION&&r.checksum===N2_PREVIOUS_SHA256))return false;
 const structure=await query<{table_name:string;columns:number;primary_key:string|null}>(`SELECT c.relname table_name,
 (SELECT count(*)::int FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) columns,
 (SELECT pg_get_constraintdef(k.oid) FROM pg_constraint k WHERE k.conrelid=c.oid AND k.contype='p' AND k.convalidated) primary_key
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='platform' AND c.relkind='r' AND c.relname=ANY($1::text[])`,[tables]);
 if(structure.length!==tables.length||!tables.every((t,i)=>structure.some(r=>r.table_name===t&&r.columns===columns[i]&&r.primary_key===pk[i])))return false;
 const got=await query<{table_name:string;trigger_name:string;function_name:string;enabled:string}>(`SELECT c.relname table_name,t.tgname trigger_name,p.proname function_name,t.tgenabled enabled
 FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
 JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace pn ON pn.oid=p.pronamespace
 WHERE n.nspname='platform' AND pn.nspname='platform' AND c.relname=ANY($1::text[]) AND NOT t.tgisinternal`,[tables]);
 return got.length===triggers.length&&triggers.every(([table,name,fn])=>got.some(r=>r.table_name===table&&r.trigger_name===name&&r.function_name===fn&&["O","A"].includes(r.enabled)));
}

/** External production deployment evidence must be independently collected
 * before enrolment. This validates the supplied claim; it does not authenticate
 * Vercel configuration or authorize a write. The actual runtime flags are not
 * inferred from a local process or from the presence of migration 074. */
export type N2RuntimeActivationProof={deploymentCodeSha:string;authorityEnabled:true;aggregatesEnabled:true;evidenceSha256:string};
export function n2RuntimeActivationProved(proof:N2RuntimeActivationProof|undefined,codeSha:string){
 return Boolean(proof&&/^[a-f0-9]{40}$/.test(codeSha)&&proof.deploymentCodeSha===codeSha&&proof.authorityEnabled===true&&proof.aggregatesEnabled===true&&/^[a-f0-9]{64}$/.test(proof.evidenceSha256));
}
