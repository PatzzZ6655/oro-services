import { jobsJson,requireJobsUser } from "@/lib/jobs-app/guard";
import { loadJob } from "@/lib/jobs-app/job-record";
import { reviewFenceDraft,reviewFenceQuote,type FenceDraft,type FenceQuoteDraft } from "@/lib/platform/invoices/fence-draft";
import { isDepartStyleTestJob } from "@/lib/jobs-app/depart-test-job";

/** Isolated candidate only. No number allocation, copy, business write or send. */
export async function POST(request:Request){
 const deny=await requireJobsUser(request);if(deny)return deny;
 if(process.env.PLATFORM_FENCE_INVOICE_CANDIDATE!=="1")return jobsJson({ok:false,message:"Fence invoice preview is not enabled."},403);
 try{
  const raw=await request.json() as FenceDraft|(FenceQuoteDraft&{documentKind:"quote"});
  const isQuote=Object.hasOwn(raw,"documentKind")&&(raw as {documentKind?:string}).documentKind==="quote";
  const draft=raw;
  if(draft.business!=="emoro")throw Error("Fence invoices use Emoro Building only.");
  const loaded=await loadJob("emoro",draft.jobId);
  if(!loaded.ok||!isDepartStyleTestJob({title:loaded.job.title,address:loaded.job.address,phones:loaded.job.contacts.map(c=>c.phone)}))return jobsJson({ok:false,message:"Only an isolated TEST job can preview the Fence invoice."},403);
  if(draft.partyA.address.trim()!==loaded.job.address.trim()||draft.partyA.name.trim()!==loaded.job.customer.trim())throw Error("Client A must match the verified work order.");
  const result=isQuote?reviewFenceQuote(draft as FenceQuoteDraft):reviewFenceDraft(draft as FenceDraft);
  return jobsJson({ok:true,...result,message:"Preview only. No invoice was created or sent."});
 }catch(reason){return jobsJson({ok:false,message:reason instanceof Error?reason.message:"Review the fence details."},422);}
}
