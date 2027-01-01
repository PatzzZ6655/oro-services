import test from "node:test";
import assert from "node:assert/strict";
import {applyPlatformMigrations} from "@/lib/platform/parallel/migrate";
import {assertLegacyRuntimeSchema,assertRuntimeSchemaGroup,legacyRuntimeSchemaSql,legacyRuntimeSeedSql,runtimeSchemaVerified,runtimeContracts} from "@/lib/platform/parallel/schema-ready";
import {testBranchId,productionBranchId} from "@/lib/platform/automations/types";
import {loadStoredVisits} from "@/lib/job-status/visit-for";
import {ensureFeedbackTable} from "@/lib/platform/feedback/store";
import {ensureLibrarySchema} from "@/lib/platform/library/store";
import type {Query} from "@/lib/jobs/queries";
const ready:{missing_columns:string[];missing_indexes:string[];invoice_amount_type:string;audit_id_default:string}={missing_columns:[],missing_indexes:[],invoice_amount_type:"numeric(12,2)",audit_id_default:"(gen_random_uuid())::text"};
function mock(shape=ready,seed=true){
 const calls:string[]=[];const query:Query=async(sql)=>{
  calls.push(sql);
  if(sql===legacyRuntimeSchemaSql)return [shape] as never[];
  if(sql===legacyRuntimeSeedSql)return [{ready:seed}] as never[];
  throw Error("unexpected query");
 };
 return {calls,query};
}
test("authoritative runtime never executes old 19 migration statements, even a passed source; branches still fenced",async()=>{
 const previous=process.env.PLATFORM_NEON_ONLY;process.env.PLATFORM_NEON_ONLY="1";
 try{
  const m=mock();await applyPlatformMigrations(m.query,testBranchId,"ALTER TABLE platform.jobs ADD COLUMN bad text;");
  assert.deepEqual(m.calls,[legacyRuntimeSchemaSql,legacyRuntimeSeedSql]);
  const denied=mock();await assert.rejects(applyPlatformMigrations(denied.query,productionBranchId),/branch/);assert.equal(denied.calls.length,0);
 }finally{if(previous===undefined)delete process.env.PLATFORM_NEON_ONLY;else process.env.PLATFORM_NEON_ONLY=previous}
});
test("missing columns, invalid indexes or unverified seeds never cause an implicit repair",async()=>{
 for(const shape of [{...ready,missing_columns:["jobs.status"]},{...ready,missing_indexes:["jobs_idx"]},{...ready,invoice_amount_type:"text"},{...ready,audit_id_default:""}]){
  const m=mock(shape);await assert.rejects(assertLegacyRuntimeSchema(m.query),/Reviewed maintenance/);assert.deepEqual(m.calls,[legacyRuntimeSchemaSql]);
 }
 const m=mock(ready,false);await assert.rejects(assertLegacyRuntimeSchema(m.query),/numbering seeds/);assert.deepEqual(m.calls,[legacyRuntimeSchemaSql,legacyRuntimeSeedSql]);
});
test("specific schema readiness guards stop runtime DDL and prohibit silently changing neighbour visit audience",async()=>{
 const previous=process.env.PLATFORM_NEON_ONLY;process.env.PLATFORM_NEON_ONLY="1";
 try{
  const m=mock();assert.equal(await runtimeSchemaVerified(m.query,"library"),true);await ensureLibrarySchema(m.query);await ensureFeedbackTable(m.query);
  assert.equal(m.calls.length,3);assert.ok(m.calls.every(x=>x===legacyRuntimeSchemaSql));
  assert.equal(runtimeContracts.feedback.indexes.platform_feedback_job_uidx,"feedback:unique");
  const calls:string[]=[];const query:Query=async(sql)=>{calls.push(sql);if(sql===legacyRuntimeSchemaSql)return [ready] as never[];throw Error("full visit read unavailable")};
  await assert.rejects(loadStoredVisits(query,"fictional"),/full visit read unavailable/);
  assert.equal(calls.length,2);assert.match(calls[1]!,/audience/);
  const missing=mock({...ready,missing_columns:["job_visits.audience"]});await assert.rejects(assertRuntimeSchemaGroup(missing.query,"visitFor"),/maintenance/);assert.equal(missing.calls.length,1);
 }finally{if(previous===undefined)delete process.env.PLATFORM_NEON_ONLY;else process.env.PLATFORM_NEON_ONLY=previous}
});
