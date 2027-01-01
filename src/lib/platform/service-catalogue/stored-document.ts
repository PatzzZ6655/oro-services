import type { Query } from "@/lib/jobs/queries";
import type { Business } from "@/lib/jobs-app/types";
import { hashReviewedSnapshot,type PriceDocumentIdentity } from "./library-review";
import type { PriceSnapshot } from "./library";
import { centsToDollarString } from "./money";
import { assertCatalogueAmountTable } from "@/lib/platform/invoices/catalogue-amount-table";

type StoredCatalogue={identity:PriceDocumentIdentity;snapshot:PriceSnapshot;reviewHash:string;docId:string;number:string;quoteSource?:{sourceSha256:string;sourceRevision:string}};
const obj=(v:unknown):Record<string,unknown>=>v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:{};
const norm=(s:string)=>s.replace(/-/g,"").toLowerCase();

/** Historical documents verify their stored hash, never current prices. An
 * incomplete reservation or mismatched document cannot refresh or send. */
export async function readStoredCatalogueDraft(query:Query,input:{business:Business;jobId:string;number:string;docId?:string;kind:"invoice"|"quote"}):Promise<StoredCatalogue|null>{
 const rows=await query<{number:string;business:string;job_id:string;sections:unknown}>(`SELECT number,business,job_id,sections FROM platform.billing_docs
 WHERE kind=$1 AND (number=$2 OR ($3<>'' AND sections->>'docId'=$3))`,[input.kind,input.number,input.docId??""]);
 const marked=rows.filter(row=>Object.hasOwn(obj(row.sections),"cataloguePricing"));
 if(!marked.length)return null;
 if(rows.length!==1||marked.length!==1)throw new Error("Catalogue document identity is ambiguous.");
 const row=marked[0]!,sections=obj(row.sections),pricing=obj(sections.cataloguePricing);
 if(pricing.state!=="registered"||row.number!==input.number||row.business!==input.business||norm(row.job_id)!==norm(input.jobId)||typeof sections.docId!=="string"||!sections.docId||input.docId&&sections.docId!==input.docId)throw new Error("Catalogue draft is not registered or identity changed.");
 const identity=pricing.identity as PriceDocumentIdentity,snapshot=pricing.snapshot as PriceSnapshot;
 if(!identity||!snapshot||identity.business!==input.business||norm(identity.jobId)!==norm(input.jobId)||identity.documentKind!==(input.kind==="invoice"?"general_invoice":"quote")||snapshot.billingEntity!==input.business||snapshot.orgId!==identity.orgId||snapshot.asOf!==identity.asOf||typeof pricing.reviewHash!=="string"||hashReviewedSnapshot(identity,snapshot)!==pricing.reviewHash)throw new Error("The frozen pricing snapshot could not be verified.");
 if(!Array.isArray(snapshot.lines)||!snapshot.lines.length||snapshot.lines.some(l=>![l.amountExGstCents,l.gstCents,l.amountIncGstCents].every(Number.isSafeInteger)||l.amountExGstCents+l.gstCents!==l.amountIncGstCents)||snapshot.lines.reduce((n,l)=>n+l.amountExGstCents,0)!==snapshot.subtotalExGstCents||snapshot.lines.reduce((n,l)=>n+l.gstCents,0)!==snapshot.gstCents||snapshot.subtotalExGstCents+snapshot.gstCents!==snapshot.totalIncGstCents)throw new Error("The frozen pricing amounts are invalid.");
 const source=obj(sections.catalogueQuoteSource);
 const quoteSource=typeof source.sourceSha256==="string"&&/^[a-f0-9]{64}$/.test(source.sourceSha256)&&typeof source.sourceRevision==="string"&&source.sourceRevision&&source.sourceRevision.length<=512?{sourceSha256:source.sourceSha256,sourceRevision:source.sourceRevision}:undefined;
 if(input.kind==="quote"&&!quoteSource)throw Error("Reviewed quotation source proof is missing.");
 return {identity,snapshot,reviewHash:pricing.reviewHash,docId:sections.docId,number:row.number,...(quoteSource?{quoteSource}:{})};
}

/** Pricing figures may be taken only from the verified frozen table. */
export function catalogueInvoiceFigures(record:StoredCatalogue,doc:unknown){
 assertCatalogueAmountTable(doc,record.snapshot);
 return {amountEx:centsToDollarString(record.snapshot.subtotalExGstCents),gst:centsToDollarString(record.snapshot.gstCents),amountInc:centsToDollarString(record.snapshot.totalIncGstCents)};
}
