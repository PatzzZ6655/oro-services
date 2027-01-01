import type {OnlineQuoteStore} from "@/lib/platform/quotes/online/store";
import type {QuoteLinkRow} from "@/lib/platform/quotes/online/types";
import {effectiveQuoteLinkStatus} from "@/lib/platform/quotes/online/lifecycle";
import {quoteTokenLookupHash} from "@/lib/platform/quotes/online/token";
import {mintQuoteLink,publishQuoteLink,type QuoteServiceResult} from "@/lib/platform/quotes/online/service";
import type {FormalPdfArtifact} from "./types";
import type {FormalSource} from "./source";
import {hashBytes} from "./source";

import {readVerifiedFormalPdf} from "./proof";
/** Existing quote number only. New link + frozen PDF committed atomically.
 * Failure after insert is thrown to ensure that the draft cannot be stranded. */
export async function publishFormalPair(source:FormalSource,store:OnlineQuoteStore,now=new Date()):Promise<QuoteServiceResult<{link:QuoteLinkRow;token:string;path:string}>>{
  if(!store.transaction)return {ok:false,status:503,message:"Formal quote storage unavailable."};
  if(!source.input.formalPdf||source.input.formalPdf.sha256!==source.pdfSha256||source.input.formalPdf.sourceSha256!==source.sourceSha256||hashBytes(source.bytes)!==source.pdfSha256)return {ok:false,status:400,message:"Formal PDF proof mismatch."};
  return store.transaction(async tx=>{
    if(!tx.insertFormalPdf||!tx.readFormalPdf||!tx.verifyFormalQuoteRef)throw new Error("Formal storage unavailable");
    if(!await tx.verifyFormalQuoteRef({business:source.input.business,jobId:source.input.jobId??"",quoteId:source.input.quoteId,docId:source.docId,recipientEmail:source.input.recipientEmail,expectedExCents:(source.input.lineItems as {amountExGstCents:number}[])[0]?.amountExGstCents,sourceSha256:source.sourceSha256,sourceRevision:source.revision}))return {ok:false,status:409,message:"Formal quote record changed or its amount is out of sync. Refresh the existing formal quote before preparing a link."};
    const draft=await mintQuoteLink({...source.input,publish:false},{store:tx,now});
    if(!draft.ok)return draft;
    const link=draft.value.link;
    await tx.insertFormalPdf({quoteLinkId:link.id,orgId:link.orgId,legalEntityId:link.legalEntityId,business:link.business,snapshotHash:link.snapshotHash,
      pdfSha256:source.pdfSha256,sourceSha256:source.sourceSha256,sourceDocId:source.docId,sourceRevision:source.revision,bytes:source.bytes});
    if(!await readVerifiedFormalPdf(link,tx))throw new Error("Formal PDF not persisted");
    const published=await publishQuoteLink(link.id,{store:tx,now});
    if(!published.ok)throw new Error("Formal quote could not be published");
    return {ok:true,value:{...draft.value,link:published.value}};
  });
}
export async function publicFormalPdf(token:string,store:OnlineQuoteStore,now=new Date()):Promise<{link:QuoteLinkRow;artifact:FormalPdfArtifact}|null>{
  if(!store.transaction)return null;
  const hash=quoteTokenLookupHash(token);if(!hash)return null;
  return store.transaction(async tx=>{
    const link=await tx.findLinkByTokenHash(hash);
    if(!link||!["published","accepted","declined"].includes(effectiveQuoteLinkStatus(link,now)))return null;
    const artifact=await readVerifiedFormalPdf(link,tx);return artifact?{link,artifact}:null;
  });
}
export async function staffFormalPdf(id:string,store:OnlineQuoteStore):Promise<{link:QuoteLinkRow;artifact:FormalPdfArtifact}|null>{
  if(!store.transaction||!id)return null;
  return store.transaction(async tx=>{
    const link=await tx.findLinkById(id);if(!link)return null;
    const artifact=await readVerifiedFormalPdf(link,tx);return artifact?{link,artifact}:null;
  });
}
export function formalPdfResponse(link:QuoteLinkRow,artifact:FormalPdfArtifact):Response{
  const number=link.snapshot.quoteNumber.replace(/[^A-Za-z0-9_-]/g,"").slice(0,80)||"Quotation";
  return new Response(new Uint8Array(artifact.bytes),{headers:{"content-type":"application/pdf","content-disposition":`attachment; filename="${number}.pdf"`,"cache-control":"no-store, private","x-robots-tag":"noindex, nofollow","referrer-policy":"no-referrer","x-content-type-options":"nosniff"}});
}
