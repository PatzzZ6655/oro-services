import test from "node:test";
import assert from "node:assert/strict";
import {workflowWriterUrl,workflowScheduleRuntime} from "@/lib/platform/workflow/runtime";
import {N2_WORKING_TARGET} from "@/lib/platform/cutover/n2-formal-schema";
test("workflow runtime is dormant, never falls back to legacy or owner credentials and pins dedicated host/TLS/role",async()=>{
 const password="synthetic-not-a-real-credential";
 const url=`postgresql://oro_workflow_writer:${password}@${N2_WORKING_TARGET.endpoint}.ap-southeast-2.aws.neon.tech/neondb?sslmode=verify-full`;
 const env={PLATFORM_WORKFLOW_RUNTIME_ENABLED:"1",PLATFORM_WORKFLOW_LEGACY_FENCE_REQUIRED:"1",WORKFLOW_DATABASE_URL:url};
 assert.equal(workflowWriterUrl({PLATFORM_WORKFLOW_RUNTIME_ENABLED:"1",WORKFLOW_DATABASE_URL:url}),null);
 assert.equal(workflowWriterUrl({WORKFLOW_DATABASE_URL:url}),null);
 assert.equal(workflowWriterUrl({PLATFORM_WORKFLOW_RUNTIME_ENABLED:"1",PLATFORM_DATABASE_URL:url}),null);
 assert.equal(workflowWriterUrl(env),url);
 for(const invalid of [url.replace("oro_workflow_writer","neondb_owner"),url.replace("verify-full","require"),url+"&host=localhost",url.replace(N2_WORKING_TARGET.endpoint,"wrong"),url.replace("/neondb","/other")]){
  assert.equal(workflowWriterUrl({...env,WORKFLOW_DATABASE_URL:invalid}),null);
 }
 const out=await workflowScheduleRuntime({})(new Request("https://fixture.example.test/jobs/api/workflow/schedule",{method:"POST"}));
 assert.equal(out.status,503);
 assert.equal((await out.json()).ok,false);
});
