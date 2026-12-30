import "server-only";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { N2_MIGRATION_ID, N2_PREVIOUS_MIGRATION, N2_PREVIOUS_SHA256, N2_WORKING_TARGET, n2FormalSchemaReady, n2WorkingIdentity, readN2DatabaseIdentity } from "./n2-formal-schema";
import { n2AggregatesEnabled, n2Required } from "./n2-runtime";

type Dependencies = { env?: Record<string,string|undefined>; open?: typeof openBillingQuery };

/** Explicit owner-only read-only evidence, on the same connection factory as N2.
 * Never disclose database identity strings, connection configuration, row counts,
 * customer data, or raw errors. This is not an activation or migration route. */
export async function runN2OwnerPreflight(input:Dependencies={}) {
 const env=input.env??process.env;
 const sha=(env.VERCEL_GIT_COMMIT_SHA??"").trim().toLowerCase();
 const authorityEnabled=n2Required(env),aggregatesEnabled=n2AggregatesEnabled(env);
 const common={wrote:false as const,deploymentSha:/^[a-f0-9]{40}$/.test(sha)?sha:"",authorityEnabled,aggregatesEnabled};
 const reject=(reason:string)=>({...common,ok:false,reason});
 if(env.VERCEL_ENV!=="production")return reject("production_only");
 if(!common.deploymentSha)return reject("deployment_sha_unverified");
 if(authorityEnabled!==aggregatesEnabled)return reject("flags_inconsistent");
 try {
  const opened=await (input.open??openBillingQuery)();
  if(!opened||opened.branch!==N2_WORKING_TARGET.branch)return reject("database_unavailable_or_wrong_branch");
  const q=opened.query;
  if(!n2WorkingIdentity(await readN2DatabaseIdentity(q)))return reject("database_identity_unverified");
  const ledger=await q<{migration_id:string;checksum:string}>("SELECT migration_id,checksum FROM platform.schema_migrations WHERE migration_id IN ($1,$2) OR migration_id ~ '^[0-9]+_n2_authority_registry[.]sql$'",[N2_PREVIOUS_MIGRATION,N2_MIGRATION_ID]);
  if(!ledger.some(r=>r.migration_id===N2_PREVIOUS_MIGRATION&&r.checksum===N2_PREVIOUS_SHA256))return reject("prior_ledger_unverified");
  const has074=ledger.some(r=>r.migration_id===N2_MIGRATION_ID);
  if(!has074){
   const rows=await q<{present:boolean}>(`SELECT EXISTS(SELECT 1 FROM unnest(ARRAY['job_source_authority','job_source_alias','job_source_authority_audit','job_calendar_historical_holds','job_source_automation_holds']) AS t(name) WHERE to_regclass('platform.'||name) IS NOT NULL) AS present`);
   if(ledger.length!==1||rows.length!==1||rows[0]?.present!==false||authorityEnabled)return reject("pre_074_state_unverified");
   return {...common,ok:true,identityVerified:true,registry:"not_installed" as const};
  }
  if(!await n2FormalSchemaReady(q))return reject("formal_schema_unverified");
  const rows=await q<{active:boolean}>(`SELECT (EXISTS(SELECT 1 FROM platform.job_source_authority) OR EXISTS(SELECT 1 FROM platform.job_source_alias) OR EXISTS(SELECT 1 FROM platform.job_calendar_historical_holds) OR EXISTS(SELECT 1 FROM platform.job_source_authority_audit) OR EXISTS(SELECT 1 FROM platform.job_source_automation_holds)) AS active`);
  if(rows.length!==1||typeof rows[0]?.active!=="boolean")return reject("registry_presence_unverified");
  if(rows[0].active&&!authorityEnabled)return reject("active_registry_requires_flags");
  return {...common,ok:true,identityVerified:true,registry:rows[0].active?"nonempty" as const:"empty" as const};
 }catch{return reject("verification_failed")}
}
