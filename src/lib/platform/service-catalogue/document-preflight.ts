import type { Query } from "@/lib/jobs/queries";
import type { PriceDocumentIdentity } from "./library-review";
import { requireReviewedLibraryPrice } from "./library-review";
import type { PriceSnapshot,ServiceVersion } from "./library";

export type ExistingDocuments={quotes:number;invoices:number;other:number};
export type CatalogueDocumentRequest={
 identity:PriceDocumentIdentity;
 selection:unknown;
 reviewHash:unknown;
 invoiceType?:string;
 quotePricing?:string;
 existingDocId?:string;
 requestedNumber?:string;
};
export type CatalogueDocumentPlan={
 identity:PriceDocumentIdentity;
 snapshot:PriceSnapshot;
 reviewHash:string;
 /** Initial opt-in only: new standalone General invoice / single-price quote. */
 mode:"new_general_invoice"|"new_single_quote";
};

const integer=(n:unknown):number=>{
 const raw=typeof n==="number"?n:typeof n==="string"&&/^\d+$/.test(n)?Number(n):NaN;
 if(!Number.isSafeInteger(raw)||raw<0)throw new Error("Prior financial records could not be verified.");
 return raw;
};

/** A conservative first rollout: any existing quote, invoice, online link,
 * or shadow record requires financial review, even if it appears unpaid.
 * Missing tables/failed queries are errors, never treated as no documents. */
export async function priorCatalogueDocuments(query:Query,jobId:string):Promise<ExistingDocuments>{
 if(!/^[a-f0-9]{32}$/.test(jobId.replace(/-/g,"").toLowerCase()))throw new Error("Invalid verified job identifier.");
 const rows=await query<{quotes:unknown;invoices:unknown;other:unknown}>(`SELECT
 (SELECT count(*) FROM platform.quotes WHERE lower(replace(job_id,'-',''))=lower(replace($1,'-',''))) +
 (SELECT count(*) FROM platform.billing_docs WHERE kind='quote' AND lower(replace(job_id,'-',''))=lower(replace($1,'-',''))) AS quotes,
 (SELECT count(*) FROM platform.invoices WHERE lower(replace(job_id,'-',''))=lower(replace($1,'-',''))) +
 (SELECT count(*) FROM platform.billing_docs WHERE kind='invoice' AND lower(replace(job_id,'-',''))=lower(replace($1,'-',''))) AS invoices,
 (SELECT count(*) FROM platform.flourish_quotes WHERE lower(replace(job_id,'-',''))=lower(replace($1,'-',''))) +
 (SELECT count(*) FROM platform.quote_links WHERE lower(replace(job_id,'-',''))=lower(replace($1,'-',''))) AS other`,[jobId]);
 if(rows.length!==1)throw new Error("Prior financial records could not be verified.");
 return {quotes:integer(rows[0]!.quotes),invoices:integer(rows[0]!.invoices),other:integer(rows[0]!.other)};
}

export function prepareCatalogueDocument(input:CatalogueDocumentRequest,versions:readonly ServiceVersion[],prior:ExistingDocuments):CatalogueDocumentPlan{
 const {identity}=input;
 if(input.existingDocId?.trim()||input.requestedNumber?.trim())throw new Error("Use the new document flow; existing or preselected number is not eligible.");
 if(identity.documentKind==="general_invoice"&&input.invoiceType!=="general")throw new Error("Catalogue pricing is limited to standalone General invoices.");
 if(identity.documentKind==="quote"&&input.quotePricing!=="one")throw new Error("Catalogue pricing is limited to a new single-price quote.");
 if(integer(prior.quotes)+integer(prior.invoices)+integer(prior.other)>0)throw new Error("Existing financial documents require review; approved prices are not recalculated.");
 const snapshot=requireReviewedLibraryPrice(identity,input.selection,versions,input.reviewHash);
 return {identity:{...identity},snapshot,reviewHash:String(input.reviewHash),mode:identity.documentKind==="general_invoice"?"new_general_invoice":"new_single_quote"};
}

/** Dependency-injected, testable ordering for a future separately-approved
 * formal document write path. This does not call any live service by itself.
 * Reserve must atomically recheck the job's financial-document vacancy and
 * store the exact snapshot/job/brand/hash BEFORE any external document copy.
 * A failed/unknown external write leaves the reservation for reconciliation. */
export async function executePreparedCatalogueDraft(input:{
 plan:CatalogueDocumentPlan;
 verifyTemplate:()=>Promise<void>;
 reserve:(plan:CatalogueDocumentPlan)=>Promise<{number:string;reservationId:string}>;
 copyAndFill:(plan:CatalogueDocumentPlan,reservation:{number:string;reservationId:string})=>Promise<{docId:string;verifiedTable:boolean}>;
 register:(plan:CatalogueDocumentPlan,reservation:{number:string;reservationId:string},docId:string)=>Promise<void>;
}):Promise<{number:string;docId:string}>{
 await input.verifyTemplate();
 const reservation=await input.reserve(input.plan);
 const prefix=input.plan.identity.business==="emoro"?"EMB_":"EMP_";
 const kind=input.plan.mode==="new_general_invoice"?"INV_":"Q_";
 if(!reservation.reservationId||!new RegExp("^"+prefix+kind+"\\d+$").test(reservation.number))throw new Error("Reserved document number is not verified.");
 const doc=await input.copyAndFill(input.plan,reservation);
 if(!doc.docId||!doc.verifiedTable)throw new Error("Document was not verified. Review the reservation before retrying.");
 await input.register(input.plan,reservation,doc.docId);
 return {number:reservation.number,docId:doc.docId};
}
