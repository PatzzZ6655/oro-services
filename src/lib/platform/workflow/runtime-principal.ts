import "server-only";
import type {Query} from "@/lib/jobs/queries";
import {normalizeEmail} from "@/lib/auth/session";
import {jobsEmailAllowed} from "@/lib/jobs-app/allowlist";
import type {Business} from "@/lib/jobs-app/types";
import type {CaseIdentity} from "./work-scope";
import type {WorkflowActor} from "./authority";

/** A Jobs session is authentication, not organization/entity authorization.
 * Explicit membership and durable writer admission are both mandatory. */
export async function resolveWorkflowActor(query:Query,email:string,business:Business,jobId:string,orgId:string):Promise<WorkflowActor|null>{
 const actorId=normalizeEmail(email);
 if(!actorId||!jobsEmailAllowed(actorId)||!orgId||!/^[a-f0-9]{32}$/.test(jobId))return null;
 const scope={orgId,legalEntityId:business,jobId};
 const rows=await query<{allowed:boolean}>(`SELECT EXISTS(
  SELECT 1 FROM workflow_rel.actor_acl a JOIN platform.jobs j
  ON (j.wf_org,j.business)=(a.org_id,a.business)
  WHERE a.actor_email=$1 AND a.org_id=$2 AND a.business=$3 AND a.can_edit_visit
  AND j.notion_id=$4 AND j.wf_phase='active'
  AND workflow_rel.writer_allowed($2,$3,$4)) AS allowed`,[actorId,orgId,business,jobId]);
 return rows.length===1&&rows[0]?.allowed===true?{scope,actorId,canEditVisit:true}:null;
}

/** Verify privileges on the actual pinned login, not just the configured role name.
 * Do not accept a session role switch, role memberships, schema ownership or a
 * broad grant to protected financial/authority tables. No writes. */
export async function attestWorkflowPrincipal(tx:Query,role:string):Promise<void>{
 const rows=await tx<{safe:boolean}>(`SELECT (
 current_user=$1 AND session_user=current_user
 AND NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole AND NOT r.rolcreatedb AND NOT r.rolinherit
 AND NOT EXISTS(SELECT 1 FROM pg_roles m WHERE m.oid<>r.oid AND pg_has_role(r.oid,m.oid,'MEMBER'))
 AND NOT has_database_privilege(current_user,current_database(),'CREATE')
 AND NOT EXISTS(SELECT 1 FROM pg_namespace n WHERE n.nspname IN('platform','workflow_rel','public')
   AND has_schema_privilege(current_user,n.oid,'CREATE'))
 AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname IN('platform','workflow_rel','public') AND c.relkind IN('r','p')
   AND (c.relowner=r.oid OR has_table_privilege(current_user,c.oid,'TRUNCATE')))
 AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE c.relkind IN('r','p') AND ((n.nspname='platform' AND c.relname IN('invoices','quotes','documents','billing_docs','billing_lines','email_outbox','job_source_authority','job_source_alias','job_calendar_historical_holds','job_source_automation_holds'))
      OR (n.nspname='workflow_rel' AND c.relname IN('writer_acl','actor_acl')))
   AND (has_any_column_privilege(current_user,c.oid,'INSERT,UPDATE') OR has_table_privilege(current_user,c.oid,'DELETE')))
 AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
   WHERE n.nspname='platform' AND c.relname IN('invoices','quotes','documents','billing_docs','billing_lines','email_outbox')
   AND has_any_column_privilege(current_user,c.oid,'SELECT'))
 ) IS TRUE AS safe FROM pg_roles r WHERE r.rolname=current_user`,[role]);
 if(rows.length!==1||rows[0]?.safe!==true)throw Error("Workflow connection is not narrowly privileged.");
}

/** Membership is re-checked in the command transaction: loss of membership
 * or a different org/entity/login must fail rather than fall back. */
export async function attestWorkflowActor(tx:Query,actor:WorkflowActor,scope:CaseIdentity):Promise<void>{
 if(scope.orgId!==actor.scope.orgId||scope.legalEntityId!==actor.scope.legalEntityId||scope.jobId!==actor.scope.jobId)throw Error("Workflow actor scope changed.");
 if(scope.legalEntityId!=="emoro"&&scope.legalEntityId!=="emporo")throw Error("Invalid workflow entity.");
 await tx("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["workflow-actor:"+scope.orgId+":"+scope.legalEntityId+":"+actor.actorId]);
 const now=await resolveWorkflowActor(tx,actor.actorId,scope.legalEntityId,scope.jobId,scope.orgId);
 if(!now||now.actorId!==actor.actorId)throw Error("Workflow membership is no longer available.");
}
