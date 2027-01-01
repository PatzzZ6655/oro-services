import type { Query } from "@/lib/jobs/queries";
import type { Business } from "@/lib/jobs-app/types";
import { neonOnlyOn,notionExitGuardOn } from "@/lib/platform/cutover/flags";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { resolveN1Owner } from "@/lib/platform/cutover/n1-ownership";
import { loadNeonJob } from "@/lib/platform/cutover/neon-jobs";
import { melbourneDate } from "@/lib/platform/invoices/editor/draft";
import { loadLibraryVersions } from "./library-store";
import type { PriceDocumentIdentity } from "./library-review";

const MIGRATION="077_service_price_library.sql";
const HASH="874fd6f30ed099232bc402ecb2419f9b90364461b16b54b99c0ba584d8576993";

/** Deliberately isolated-only until production schema and exact rollout are independently approved. */
export function serviceLibraryCandidateEnabled(env:object=process.env):boolean{
 return (env as {PLATFORM_SERVICE_PRICE_LIBRARY_ISOLATED?:string}).PLATFORM_SERVICE_PRICE_LIBRARY_ISOLATED==="1"&&neonOnlyOn(env)&&notionExitGuardOn(env);
}

export async function serviceLibrarySchemaReady(query:Query):Promise<boolean>{
 try{
   const found=await query<{checksum:string}>("SELECT checksum FROM platform.schema_migrations WHERE migration_id=$1",[MIGRATION]);
   if(found.length!==1||found[0]!.checksum!==HASH)return false;
   const shape=await query<{name:string;type:string;nullable:string}>("SELECT column_name AS name,data_type AS type,is_nullable AS nullable FROM information_schema.columns WHERE table_schema='platform' AND table_name='service_catalogue'");
   const expected={org_id:"text",service_id:"text",version:"integer",effective_from:"date",service_name:"text",aliases:"ARRAY",catalogue_brand:"text",trade_category:"text",active:"boolean",public_visible:"boolean",rate_spec:"jsonb",source_ref:"text",approved_by:"text",approval_ref:"text",created_at:"timestamp with time zone"};
   if(shape.length!==Object.keys(expected).length||!Object.entries(expected).every(([name,type])=>shape.some(c=>c.name===name&&c.type===type&&c.nullable==="NO")))return false;
   const constraints=await query<{name:string;valid:boolean;definition:string}>("SELECT conname AS name,convalidated AS valid,pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid='platform.service_catalogue'::regclass");
   if(!constraints.some(c=>c.name==="service_library_pk"&&c.valid&&c.definition==="PRIMARY KEY (org_id, service_id, version)")||
      !constraints.some(c=>c.name==="service_library_rate_kind"&&c.valid&&/rate_spec.*kind.*quote_required/.test(c.definition))||
      !constraints.some(c=>c.name==="service_library_public_approved"&&c.valid&&/public_visible.*quote_required/.test(c.definition)))return false;
   const indexes=await query<{valid:boolean;ready:boolean}>("SELECT indisvalid AS valid,indisready AS ready FROM pg_index WHERE indrelid='platform.service_catalogue'::regclass AND indisprimary");
   if(indexes.length!==1||!indexes[0]!.valid||!indexes[0]!.ready)return false;
   const triggers=await query<{name:string;enabled:string;function_name:string;function_schema:string}>("SELECT t.tgname AS name,t.tgenabled AS enabled,p.proname AS function_name,n.nspname AS function_schema FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace WHERE t.tgrelid='platform.service_catalogue'::regclass AND NOT t.tgisinternal");
   return [["service_library_append","service_library_append_guard"],["service_library_immutable","service_library_immutable"],["service_library_no_truncate","service_library_immutable"]].every(([name,fn])=>triggers.some(t=>t.name===name&&t.function_name===fn&&t.function_schema==="platform"&&["O","A"].includes(t.enabled)));
 }catch{return false;}
}

export async function openCandidateLibrary(){
 if(!serviceLibraryCandidateEnabled())throw new Error("Service price library is not enabled.");
 const opened=await openBillingQuery();
 if(!opened||opened.branch!=="local-isolated"||!await serviceLibrarySchemaReady(opened.query))throw new Error("Isolated service library schema has not been verified.");
 const asOf=melbourneDate();
 return {query:opened.query,orgId:"oro",asOf,versions:await loadLibraryVersions(opened.query,"oro",asOf)};
}

export async function openCandidatePriceContext(input:{business:Business;jobId:string;documentKind:"general_invoice"|"quote"}){
 const opened=await openCandidateLibrary();
 const owner=await resolveN1Owner({jobId:input.jobId,business:input.business,query:opened.query,mode:"read"});
 if(owner.source!=="neon"||owner.business!==input.business)throw new Error("Job or entity is not verified.");
 const job=await loadNeonJob(input.business,owner.id,opened.query);
 if(!job||!job.address.trim())throw new Error("Job context is unavailable.");
 const identity:PriceDocumentIdentity={orgId:"oro",business:input.business,jobId:owner.id,documentKind:input.documentKind,asOf:melbourneDate()};
 return {identity:{...identity,asOf:opened.asOf},versions:opened.versions};
}
