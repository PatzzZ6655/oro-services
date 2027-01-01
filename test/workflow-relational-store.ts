import type {Query} from "@/lib/jobs/queries";
import {createRelationalWorkflowStore} from "@/lib/platform/workflow/relational-store";

/** Test-only adapter uses the same relational store as the proposed runtime. */
export function relationalWorkflowProof(query:Query,role:string,authorizeLocked?:Parameters<typeof createRelationalWorkflowStore>[3]){
 if(!/^wf_writer_[a-f0-9]{32}$/.test(role))throw Error("Fixture writer role required.");
 return createRelationalWorkflowStore(query,async tx=>{
  const [isolate]=await tx<{valid:boolean}>(`SELECT ((current_database() ~ '^a2_[a-f0-9]{32}$' AND host(inet_server_addr()) IN ('127.0.0.1','::1') AND coalesce(current_setting('neon.branch_id',true),'')='' AND coalesce(current_setting('neon.project_id',true),'')='' AND coalesce(current_setting('neon.endpoint_id',true),'')='') IS TRUE) valid`);
  if(isolate?.valid!==true)throw Error("Relational workflow proof is isolated only.");
 },role,authorizeLocked);
}
