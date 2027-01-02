import 'server-only';
import type {Query} from '@/lib/jobs/queries';
import {N2_WORKING_TARGET,n2WorkingIdentity,n2LoopbackIdentity,readN2DatabaseIdentity} from '@/lib/platform/cutover/n2-formal-schema';

export type ProviderLane='calendar'|'archive';
type Env=Readonly<Record<string,string|undefined>>;
const specs={
 calendar:{role:'oro_a5_dispatcher',url:'ORO_A5_DISPATCH_DATABASE_URL',mode:'ORO_A5_DISPATCH_MODE'},
 archive:{role:'oro_a13_archiver',url:'ORO_A13_ARCHIVE_DATABASE_URL',mode:'ORO_A13_ARCHIVE_MODE'},
} as const;
const hosts=new Set([N2_WORKING_TARGET.endpoint+'.ap-southeast-2.aws.neon.tech',N2_WORKING_TARGET.endpoint+'-pooler.ap-southeast-2.aws.neon.tech']);
/** Manual-only, exact target and principal, no owner/legacy/alternate URL fallback.
 * Credential availability is not provider authorization. No route opens this yet. */
export function providerDatabaseUrl(lane:ProviderLane,env:Env=process.env):string|null{
 const spec=specs[lane];if(!spec||env[spec.mode]!=='manual-pilot')return null;
 if(lane==='calendar'&&(env.PLATFORM_WORKFLOW_RUNTIME_ENABLED!=='1'||env.PLATFORM_WORKFLOW_LEGACY_FENCE_REQUIRED!=='1'))return null;
 try{
  const u=new URL(env[spec.url]??'');
  if(!['postgres:','postgresql:'].includes(u.protocol)||!hosts.has(u.hostname)||u.pathname!=='/'+N2_WORKING_TARGET.db||u.port&&u.port!=='5432'||u.username!==spec.role||!u.password||u.hash)return null;
  const keys=[...u.searchParams.keys()];if(new Set(keys).size!==keys.length||keys.some(k=>!['sslmode','channel_binding'].includes(k)))return null;
  if(u.searchParams.get('sslmode')!=='verify-full')return null;
  const cb=u.searchParams.get('channel_binding');if(cb!==null&&!['require','prefer'].includes(cb))return null;
  return u.href;
 }catch{return null;}
}
const expectedTables={calendar:{reads:['platform.jobs','platform.job_visits','platform.job_source_alias','platform.job_source_authority','platform.job_calendar_historical_holds','workflow_rel.writer_acl','workflow_rel.actor_acl','workflow_rel.work_item','workflow_rel.visit_item','workflow_rel.visit_history','workflow_rel.receipt','workflow_rel.calendar_intent'],inserts:[],updates:['platform.jobs','workflow_rel.calendar_intent']},archive:{reads:['platform.archive_scope_acl','platform.archive_intents','platform.archive_events'],inserts:['platform.archive_intents','platform.archive_events'],updates:['platform.archive_intents']}} as const;
const allowedUpdates={calendar:{'platform.jobs':['wf_case_revision'],'workflow_rel.calendar_intent':['claimed_by','dispatch_plan','dispatch_sha256','evidence_ref','provider_event_id','state']},archive:{'platform.archive_intents':['reserved_at']}} as const;
const narrowCalendarRead={
 'platform.jobs':['business','google_calendar_event_id','notion_id','wf_authority_revision','wf_case_revision','wf_org','wf_phase'],
 'platform.job_visits':['event_id','id','job_id','position','visit_date','visit_time','wf_access','wf_access_evidence','wf_appointment_evidence','wf_business','wf_org','wf_revision','wf_status'],
 'platform.job_source_alias':['alias_id','business','job_id'],
 'platform.job_source_authority':['business','evidence_sha256','job_id','phase','revision'],
 'platform.job_calendar_historical_holds':['current_business','event_id','job_id','original_business'],
} as const;
const same=(a:readonly string[],b:readonly string[])=>{const x=[...a].sort(),y=[...b].sort();return x.length===y.length&&x.every((v,i)=>v===y[i]);};
const policySpecs={
 "calendar": [
  [
   "platform.job_calendar_historical_holds",
   "wf_dispatch_n2_read",
   "r",
   "(EXISTS ( SELECT 1 FROM workflow_rel.writer_acl a WHERE ((a.role_name = CURRENT_USER) AND (a.job_id = job_calendar_historical_holds.job_id))))",
   null
  ],
  [
   "platform.job_source_alias",
   "wf_dispatch_n2_read",
   "r",
   "(EXISTS ( SELECT 1 FROM workflow_rel.writer_acl a WHERE ((a.role_name = CURRENT_USER) AND (a.job_id = job_source_alias.job_id))))",
   null
  ],
  [
   "platform.job_source_authority",
   "wf_dispatch_n2_read",
   "r",
   "(EXISTS ( SELECT 1 FROM workflow_rel.writer_acl a WHERE ((a.role_name = CURRENT_USER) AND (a.job_id = job_source_authority.job_id))))",
   null
  ],
  [
   "platform.job_visits",
   "wf_dispatch_visits_read",
   "r",
   "workflow_rel.writer_allowed(wf_org, wf_business, job_id)",
   null
  ],
  [
   "platform.jobs",
   "wf_dispatch_jobs_lock",
   "w",
   "workflow_rel.writer_allowed(wf_org, business, notion_id)",
   "false"
  ],
  [
   "platform.jobs",
   "wf_dispatch_jobs_read",
   "r",
   "workflow_rel.writer_allowed(wf_org, business, notion_id)",
   null
  ],
  [
   "workflow_rel.actor_acl",
   "wf_dispatch_actor_read",
   "r",
   "(EXISTS ( SELECT 1 FROM workflow_rel.writer_acl a WHERE ((a.role_name = CURRENT_USER) AND (a.org_id = actor_acl.org_id) AND (a.business = actor_acl.business))))",
   null
  ],
  [
   "workflow_rel.calendar_intent",
   "wf_dispatch_intent_write",
   "w",
   "workflow_rel.writer_allowed(org_id, business, job_id)",
   "workflow_rel.writer_allowed(org_id, business, job_id)"
  ],
  [
   "workflow_rel.calendar_intent",
   "wf_dispatch_read",
   "r",
   "workflow_rel.writer_allowed(org_id, business, job_id)",
   null
  ],
  [
   "workflow_rel.receipt",
   "wf_dispatch_read",
   "r",
   "workflow_rel.writer_allowed(org_id, business, job_id)",
   null
  ],
  [
   "workflow_rel.visit_history",
   "wf_dispatch_read",
   "r",
   "workflow_rel.writer_allowed(org_id, business, job_id)",
   null
  ],
  [
   "workflow_rel.visit_item",
   "wf_dispatch_read",
   "r",
   "workflow_rel.writer_allowed(org_id, business, job_id)",
   null
  ],
  [
   "workflow_rel.work_item",
   "wf_dispatch_read",
   "r",
   "workflow_rel.writer_allowed(org_id, business, job_id)",
   null
  ],
  [
   "workflow_rel.writer_acl",
   "wf_dispatch_acl_self",
   "r",
   "(role_name = CURRENT_USER)",
   null
  ]
 ],
 "archive": [
  [
   "platform.archive_events",
   "archive_event_append",
   "a",
   null,
   "(EXISTS ( SELECT 1 FROM platform.archive_intents i WHERE (i.manifest_hash = archive_events.manifest_hash)))"
  ],
  [
   "platform.archive_events",
   "archive_event_read",
   "r",
   "(EXISTS ( SELECT 1 FROM platform.archive_intents i WHERE (i.manifest_hash = archive_events.manifest_hash)))",
   null
  ],
  [
   "platform.archive_intents",
   "archive_intent_insert",
   "a",
   null,
   "(EXISTS ( SELECT 1 FROM platform.archive_scope_acl a WHERE ((a.role_name = CURRENT_USER) AND (a.org_id = archive_intents.org_id) AND (a.legal_entity_id = archive_intents.legal_entity_id) AND (a.scope_id = archive_intents.scope_id))))"
  ],
  [
   "platform.archive_intents",
   "archive_intent_lock_only",
   "w",
   "(EXISTS ( SELECT 1 FROM platform.archive_scope_acl a WHERE ((a.role_name = CURRENT_USER) AND (a.org_id = archive_intents.org_id) AND (a.legal_entity_id = archive_intents.legal_entity_id) AND (a.scope_id = archive_intents.scope_id))))",
   "false"
  ],
  [
   "platform.archive_intents",
   "archive_intent_select",
   "r",
   "(EXISTS ( SELECT 1 FROM platform.archive_scope_acl a WHERE ((a.role_name = CURRENT_USER) AND (a.org_id = archive_intents.org_id) AND (a.legal_entity_id = archive_intents.legal_entity_id) AND (a.scope_id = archive_intents.scope_id))))",
   null
  ],
  [
   "platform.archive_scope_acl",
   "archive_acl_self",
   "r",
   "(role_name = CURRENT_USER)",
   null
  ]
 ]
} as const;
const functionSpecs={
 "calendar": [
  [
   "workflow_rel.calendar_dispatch_immutable",
   "",
   "fb5edea86b856b29839c376d6b26c56c",
   "v"
  ],
  [
   "workflow_rel.calendar_evidence_immutable",
   "",
   "209d46109ada3f40022afc1b6f9ff829",
   "v"
  ],
  [
   "workflow_rel.writer_allowed",
   "org text, biz text, jid text",
   "9a639653d68af63005a21260bc0d5f8d",
   "s"
  ]
 ],
 "archive": [
  [
   "platform.archive_event_guard",
   "",
   "689363433ff8a09525f2993c6bf7b76a",
   "v"
  ],
  [
   "platform.archive_immutable",
   "",
   "d9c0bb9aed9df1190f32eb4bd5a965a5",
   "v"
  ]
 ]
} as const;
const triggerSpecs={
 "calendar": [
  [
   "workflow_rel.calendar_intent",
   "wf_calendar_dispatch_immutable",
   "workflow_rel.calendar_dispatch_immutable",
   31
  ],
  [
   "workflow_rel.calendar_intent",
   "wf_calendar_dispatch_no_truncate",
   "workflow_rel.calendar_dispatch_immutable",
   34
  ],
  [
   "workflow_rel.calendar_intent",
   "wf_calendar_evidence_immutable",
   "workflow_rel.calendar_evidence_immutable",
   19
  ]
 ],
 "archive": [
  [
   "platform.archive_events",
   "archive_event_sequence",
   "platform.archive_event_guard",
   7
  ],
  [
   "platform.archive_events",
   "archive_events_immutable",
   "platform.archive_immutable",
   27
  ],
  [
   "platform.archive_events",
   "archive_events_no_truncate",
   "platform.archive_immutable",
   34
  ],
  [
   "platform.archive_intents",
   "archive_intents_immutable",
   "platform.archive_immutable",
   27
  ],
  [
   "platform.archive_intents",
   "archive_intents_no_truncate",
   "platform.archive_immutable",
   34
  ]
 ]
} as const;
const refused=()=>Error('Provider database admission denied.');
/** Attest the exact login and effective grants in the same transaction as its action.
 * role is supplied only by the pinned runtime; override is restricted to the isolated fixture test.
 * No secret, customer contents, scope grant or external provider call. */
async function attestProviderPrincipal(tx:Query,lane:ProviderLane,role:string):Promise<void>{
 const p=await tx<{safe:boolean}>(`SELECT (current_user=$1 AND session_user=current_user AND r.rolcanlogin AND NOT r.rolsuper AND NOT r.rolinherit AND NOT r.rolbypassrls AND NOT r.rolcreaterole AND NOT r.rolcreatedb AND NOT r.rolreplication
 AND NOT EXISTS(SELECT 1 FROM pg_roles m WHERE m.oid<>r.oid AND pg_has_role(r.oid,m.oid,'MEMBER'))
 AND NOT has_database_privilege(current_user,current_database(),'CREATE')
 AND NOT EXISTS(SELECT 1 FROM pg_namespace n WHERE n.nspname IN ('platform','workflow_rel','public') AND has_schema_privilege(current_user,n.oid,'CREATE'))
 AND NOT EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname IN ('platform','workflow_rel','public') AND p.prosecdef AND has_function_privilege(current_user,p.oid,'EXECUTE'))
 ) IS TRUE AS safe FROM pg_roles r WHERE rolname=current_user`,[role]);
 if(p.length!==1||p[0]?.safe!==true)throw refused();
 const grants=await tx<{table_name:string;reads:boolean;inserts:boolean;updates:boolean;deletes:boolean;rls:boolean;owner:boolean}>(`SELECT n.nspname||'.'||c.relname AS table_name,has_any_column_privilege(current_user,c.oid,'SELECT') reads,has_any_column_privilege(current_user,c.oid,'INSERT') inserts,has_any_column_privilege(current_user,c.oid,'UPDATE') updates,has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE') deletes,c.relrowsecurity rls,pg_get_userbyid(c.relowner)=current_user owner FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('platform','workflow_rel','public') AND c.relkind IN ('r','p','v','m','f')`);
 const expected=expectedTables[lane];if(!expected||grants.some(g=>g.deletes||g.owner||((g.reads||g.inserts||g.updates)&&!g.rls))||!same(grants.filter(g=>g.reads).map(g=>g.table_name),expected.reads)||!same(grants.filter(g=>g.inserts).map(g=>g.table_name),expected.inserts)||!same(grants.filter(g=>g.updates).map(g=>g.table_name),expected.updates))throw refused();
 const updateSpec=allowedUpdates[lane] as Record<string,readonly string[]>;
 const readSpec:Record<string,readonly string[]>=lane==='calendar'?narrowCalendarRead:{};
 const toCheck=[...new Set([...Object.keys(updateSpec),...Object.keys(readSpec)])];
 const columns=await tx<{table_name:string;column_name:string;reads:boolean;updates:boolean}>(`SELECT n.nspname||'.'||c.relname AS table_name,a.attname AS column_name,has_column_privilege(current_user,c.oid,a.attnum,'SELECT') reads,has_column_privilege(current_user,c.oid,a.attnum,'UPDATE') updates FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid WHERE n.nspname||'.'||c.relname=ANY($1::text[]) AND a.attnum>0 AND NOT a.attisdropped`,[toCheck]);
 for(const [table,cols] of Object.entries(updateSpec))if(!same(columns.filter(c=>c.table_name===table&&c.updates).map(c=>c.column_name),cols))throw refused();
 for(const [table,cols] of Object.entries(readSpec))if(!same(columns.filter(c=>c.table_name===table&&c.reads).map(c=>c.column_name),cols))throw refused();
 // Verify exact admitted policies, not only RLS enabled. PUBLIC or any wider
 // policy for this login on a readable table prevents runtime admission.
 const policies=await tx<{table_name:string;name:string;command:string;permissive:boolean;role_count:number;own_role:boolean;using_expr:string|null;check_expr:string|null}>(`SELECT n.nspname||'.'||c.relname AS table_name,p.polname AS name,p.polcmd AS command,p.polpermissive AS permissive,cardinality(p.polroles)::int AS role_count,(SELECT oid FROM pg_roles WHERE rolname=current_user)=ANY(p.polroles) AS own_role,pg_get_expr(p.polqual,p.polrelid) AS using_expr,pg_get_expr(p.polwithcheck,p.polrelid) AS check_expr FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname||'.'||c.relname=ANY($1::text[]) AND (0=ANY(p.polroles) OR (SELECT oid FROM pg_roles WHERE rolname=current_user)=ANY(p.polroles))`,[expected.reads]);
 const normalized=(x:string|null)=>x===null?null:x.replace(/\s+/g,' ').trim();
 const actual=policies.map(p=>JSON.stringify([p.table_name,p.name,p.command,normalized(p.using_expr),normalized(p.check_expr)]));
 if(policies.some(p=>!p.permissive||p.role_count!==1||!p.own_role)||!same(actual,policySpecs[lane].map(p=>JSON.stringify(p))))throw refused();
 // Pin installed 084 protection definitions and 078's scope predicate, not just names.
 const functions=await tx<{function_name:string;args:string;source_md5:string;security_definer:boolean;volatility:string;no_config:boolean}>(`SELECT n.nspname||'.'||p.proname AS function_name,pg_get_function_identity_arguments(p.oid) AS args,md5(p.prosrc) AS source_md5,p.prosecdef AS security_definer,p.provolatile AS volatility,p.proconfig IS NULL AS no_config FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname||'.'||p.proname=ANY($1::text[])`,[functionSpecs[lane].map(f=>f[0])]);
 if(functions.some(f=>f.security_definer||!f.no_config)||!same(functions.map(f=>JSON.stringify([f.function_name,f.args,f.source_md5,f.volatility])),functionSpecs[lane].map(f=>JSON.stringify(f))))throw refused();
 const triggerTables=[...new Set(triggerSpecs[lane].map(t=>t[0]))];
 const tr=await tx<{table_name:string;name:string;function_name:string;trigger_type:number;enabled:string;unconditional:boolean;args:number}>(`SELECT n.nspname||'.'||c.relname AS table_name,t.tgname AS name,pn.nspname||'.'||p.proname AS function_name,t.tgtype::int AS trigger_type,t.tgenabled AS enabled,t.tgqual IS NULL AS unconditional,t.tgnargs::int AS args FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace pn ON pn.oid=p.pronamespace WHERE n.nspname||'.'||c.relname=ANY($1::text[]) AND NOT t.tgisinternal`,[triggerTables]);
 if(tr.some(t=>t.enabled!=='O'||!t.unconditional||t.args!==0)||!same(tr.map(t=>JSON.stringify([t.table_name,t.name,t.function_name,t.trigger_type])),triggerSpecs[lane].map(t=>JSON.stringify(t))))throw refused();

}
export async function attestProviderRuntime(tx:Query,lane:ProviderLane):Promise<void>{
 if(!n2WorkingIdentity(await readN2DatabaseIdentity(tx)))throw refused();
 await attestProviderPrincipal(tx,lane,specs[lane].role);
}

/** Explicitly isolated real-PG proof. It cannot attest any Neon/shared target. */
export async function attestIsolatedProviderPrincipal(tx:Query,lane:ProviderLane,role:string):Promise<void>{
 const fixtureRole=lane==='calendar'?/^wf_writer_[a-f0-9]{32}$/:/^a13_fixture_[a-f0-9]{16}$/;
 if(!fixtureRole.test(role)||!n2LoopbackIdentity(await readN2DatabaseIdentity(tx)))throw refused();
 await attestProviderPrincipal(tx,lane,role);
}
