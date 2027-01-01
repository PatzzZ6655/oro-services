import type { Query } from "@/lib/jobs/queries";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";
import { neonOnlyOn,notionExitGuardOn } from "@/lib/platform/cutover/flags";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import { resolveN1Owner } from "@/lib/platform/cutover/n1-ownership";
import { loadNeonJob } from "@/lib/platform/cutover/neon-jobs";
import { isDepartStyleTestJob } from "@/lib/jobs-app/depart-test-job";
import { serviceLibrarySchemaReady } from "./library-runtime";
import { loadLibraryVersions } from "./library-store";
import { melbourneDate } from "@/lib/platform/invoices/editor/draft";
import type { Business } from "@/lib/jobs-app/types";
import type { PriceDocumentIdentity } from "./library-review";

/** Off by default. Enabling document creation is separate from schema installation and read-only preview. */
export function catalogueDocumentsLiveOn(env:object=process.env):boolean{
 return (env as {PLATFORM_SERVICE_PRICE_LIBRARY_DOCUMENTS_LIVE?:string}).PLATFORM_SERVICE_PRICE_LIBRARY_DOCUMENTS_LIVE==="1"&&neonOnlyOn(env)&&notionExitGuardOn(env);
}
export const catalogueJobLock=(org:string,jobId:string)=>"oro-document:"+org+":"+jobId.replace(/-/g,"").toLowerCase();

/** Preview is explicitly independent of all financial-document gates. */
export function cataloguePreviewOn(env:object=process.env):boolean{
 return (env as {PLATFORM_SERVICE_PRICE_LIBRARY_PREVIEW?:string}).PLATFORM_SERVICE_PRICE_LIBRARY_PREVIEW==="1"&&neonOnlyOn(env)&&notionExitGuardOn(env);
}
async function openVerifiedCatalogueDatabase(){
 const opened=await openBillingQuery();
 if(!opened||opened.branch!=="br-soft-paper-a7pdzxfd")throw new Error("The document database is not verified.");
 const target=await opened.query<{project:string;branch:string;endpoint:string;database:string}>("SELECT current_setting('neon.project_id',true) AS project,current_setting('neon.branch_id',true) AS branch,current_setting('neon.endpoint_id',true) AS endpoint,current_database() AS database");
 if(target.length!==1||target[0]?.project!=="holy-heart-67062063"||target[0]?.branch!=="br-soft-paper-a7pdzxfd"||target[0]?.endpoint!=="ep-floral-hill-a7fyjkwf"||target[0]?.database!=="neondb"||!await serviceLibrarySchemaReady(opened.query))throw new Error("The live price library has not been verified.");
 return opened;
}

export async function verifiedLiveCatalogueDatabase(){
 if(!catalogueDocumentsLiveOn())throw new Error("Catalogue document creation is disabled.");
 return openVerifiedCatalogueDatabase();
}
export async function verifiedPreviewCatalogueLibrary(){
 if(!cataloguePreviewOn())throw new Error("Catalogue preview is disabled.");
 const opened=await openVerifiedCatalogueDatabase();
 const asOf=melbourneDate();
 return {orgId:"oro",asOf,versions:await loadLibraryVersions(opened.query,"oro",asOf),query:opened.query};
}
export async function verifiedPreviewCatalogueContext(input:{business:Business;jobId:string;documentKind:"general_invoice"|"quote"}){
 const opened=await verifiedPreviewCatalogueLibrary();
 const owner=await resolveN1Owner({jobId:input.jobId,business:input.business,query:opened.query,mode:"read"});
 if(owner.source!=="neon"||owner.business!==input.business)throw new Error("Job or billing entity could not be verified.");
 const job=await loadNeonJob(input.business,owner.id,opened.query);
 if(!job||!job.address.trim())throw new Error("Job context is unavailable.");
 const identity:PriceDocumentIdentity={orgId:"oro",business:input.business,jobId:owner.id,documentKind:input.documentKind,asOf:opened.asOf};
 return {identity,versions:opened.versions};
}
export async function verifiedLiveCatalogueLibrary(){
 const opened=await verifiedLiveCatalogueDatabase();
 const asOf=melbourneDate();
 return {query:opened.query,orgId:"oro",asOf,versions:await loadLibraryVersions(opened.query,"oro",asOf)};
}

export async function verifiedLiveCatalogueContext(input:{business:Business;jobId:string;documentKind:"general_invoice"|"quote"}){
 const opened=await verifiedLiveCatalogueLibrary();
 const owner=await resolveN1Owner({jobId:input.jobId,business:input.business,query:opened.query,mode:"write"});
 if(owner.source!=="neon"||owner.business!==input.business)throw new Error("Job or billing entity could not be verified.");
 const job=await loadNeonJob(input.business,owner.id,opened.query);
 if(!job||!job.address.trim()||!job.customer.trim()||isDepartStyleTestJob({title:job.title,address:job.address,phones:job.contacts.map(c=>c.phone)}))throw new Error("Verified real work order is required.");
 const identity:PriceDocumentIdentity={orgId:"oro",business:input.business,jobId:owner.id,documentKind:input.documentKind,asOf:opened.asOf};
 const versions=opened.versions.map(({approvedBy,approvalRef,...row})=>row);
 return {identity,versions,query:opened.query,job};
}

/** While live catalogue creation is enabled, an existing manual draft path
 * must not touch a job with a reserved/registered catalogue document. */
export async function assertLegacyCatalogueClear(query:Query,jobId:string):Promise<void>{
 const found=await query<{n:string|number}>(`SELECT count(*) AS n FROM platform.billing_docs
 WHERE lower(replace(job_id,'-',''))=lower(replace($1,'-',''))
 AND coalesce(sections,'{}'::jsonb)?'cataloguePricing'`,[jobId]);
 if(found.length!==1||Number(found[0]?.n)!==0)throw new Error("A catalogue document is already reserved for this work order. Review it instead of creating a duplicate.");
}

/** Share the exact per-job transaction lock for the existing manual number
 * reservation and catalogue reservation. No behaviour change while flag off.
 * The lock covers database reservation only, never an external copy. */
export async function reserveLegacyWithCatalogueGuard<T>(query:Query,jobId:string,operation:(tx:Query)=>Promise<T>,env:object=process.env):Promise<T>{
 if(!catalogueDocumentsLiveOn(env))return operation(query);
 return runQueryTransaction(query,async tx=>{
   await tx("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[catalogueJobLock("oro",jobId)]);
   await assertLegacyCatalogueClear(tx,jobId);
   return operation(tx);
 });
}
