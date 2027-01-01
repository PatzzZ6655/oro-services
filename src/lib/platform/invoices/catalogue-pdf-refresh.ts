import type { Business } from "@/lib/jobs-app/types";
import { verifiedLiveCatalogueDatabase } from "@/lib/platform/service-catalogue/live-admission";
import { readStoredCatalogueDraft } from "@/lib/platform/service-catalogue/stored-document";
import { resolveN1Owner } from "@/lib/platform/cutover/n1-ownership";
import { loadNeonJob } from "@/lib/platform/cutover/neon-jobs";
import { draftInvoiceFolder,invoiceRecordDueDate } from "@/lib/platform/billing/invoice-copy";
import { selectA10Template,verifyA10ExistingDraft } from "./a10-production-template";
import { verifyCatalogueInvoiceIdentity } from "@/lib/platform/drive/catalogue-invoice";
import { invoiceDocJson } from "@/lib/platform/drive/invoice-template";
import { driveFullAccessToken } from "@/lib/platform/drive/token";
import { prepareCatalogueInvoicePdfProof } from "./catalogue-pdf-proof";
import { claimOfficialCatalogueInvoicePdf,retainCatalogueInvoicePdf,registerOfficialCatalogueInvoicePdf } from "./catalogue-pdf-retention";
import { centsToDollarString } from "@/lib/platform/service-catalogue/money";
import { isDepartStyleTestJob } from "@/lib/jobs-app/depart-test-job";

/** Guarded native refresh: a frozen reviewed invoice can retain its first PDF
 * only. If the source changes or retention outcome is uncertain, hold it.
 * Delivery remains separately blocked pending existing send-family integration. */
export async function refreshCatalogueInvoicePdf(input:{business:Business;jobId:string;number:string;docId:string;fetchImpl:typeof fetch}):Promise<Record<string,unknown>>{
 const opened=await verifiedLiveCatalogueDatabase();
 const owner=await resolveN1Owner({jobId:input.jobId,business:input.business,query:opened.query,mode:"write"});
 if(owner.source!=="neon"||owner.business!==input.business)throw Error("Job authority unavailable.");
 const job=await loadNeonJob(input.business,owner.id,opened.query);
 if(!job||!job.customer.trim()||!job.address.trim()||isDepartStyleTestJob({title:job.title,address:job.address,phones:job.contacts.map(c=>c.phone)}))throw Error("Verified real job required.");
 const draft=await readStoredCatalogueDraft(opened.query,{...input,jobId:owner.id,kind:"invoice"});
 if(!draft)throw Error("Reviewed invoice reservation unavailable.");
 const selected=selectA10Template({business:input.business,kind:"general",realInvoice:true});
 const token=await driveFullAccessToken(input.fetchImpl);
 if(selected.mode!=="v4"||!token)throw Error("Invoice template or storage unavailable.");
 await verifyA10ExistingDraft({docId:input.docId,expectedParentId:draftInvoiceFolder[input.business],token,fetchImpl:input.fetchImpl,env:process.env});
 const read=()=>invoiceDocJson(token,input.docId,input.fetchImpl);
 let title="";
 const proof=await prepareCatalogueInvoicePdfProof({docId:input.docId,reviewHash:draft.reviewHash,snapshot:draft.snapshot,read,
  verifyIdentity:doc=>{
   verifyCatalogueInvoiceIdentity({record:selected.template,doc,number:input.number,customer:job.customer,address:job.address});
   const name=(doc as {title?:unknown}).title;
   if(typeof name!=="string"||!name.startsWith(input.number+" ")&&!name.startsWith(input.number+"_"))throw Error("Source title does not match invoice number.");
   if(title&&title!==name)throw Error("Source title changed inside export.");title=name;
  },exportOriginal:async()=>{
   const r=await input.fetchImpl(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(input.docId)}/export?mimeType=application%2Fpdf`,{headers:{authorization:`Bearer ${token}`,accept:"application/pdf"},signal:AbortSignal.timeout(30000)});
   if(!r.ok)throw Error("Original PDF export failed.");return new Uint8Array(await r.arrayBuffer());
  }});
 const claimId=await claimOfficialCatalogueInvoicePdf(opened.query,{...input,jobId:owner.id,proof});
 const retained=await retainCatalogueInvoicePdf({token,business:input.business,number:input.number,title,proof,fetchImpl:input.fetchImpl});
 await registerOfficialCatalogueInvoicePdf(opened.query,{...input,jobId:owner.id,proof:retained,claimId});
 return {ok:true,mode:"invoiceRefresh",invoiceNumber:input.number,docId:input.docId,docUrl:"https://docs.google.com/document/d/"+input.docId,pdfId:retained.pdfId,pdfUrl:retained.pdfUrl,amountEx:centsToDollarString(draft.snapshot.subtotalExGstCents),amountInc:centsToDollarString(draft.snapshot.totalIncGstCents),dueDate:invoiceRecordDueDate("general",draft.identity.asOf),message:"Verified original PDF retained against the official draft. No email was sent."};
}
