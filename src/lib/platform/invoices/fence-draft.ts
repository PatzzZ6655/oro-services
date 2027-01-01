import {createHash} from "node:crypto";
import { centsToDollarString,splitInclusiveGst } from "@/lib/platform/service-catalogue/money";
import { generalDueDate } from "@/lib/platform/billing/invoice-copy";
import type { TextReplace } from "@/lib/platform/billing/invoice-copy";

export type FenceParty={name:string;address:string;contact:string;lotDp:string};
export type FenceDraft={business:"emoro";jobId:string;partyA:FenceParty;partyB:FenceParty;alignment:string;lengthMetres:string;fromPoint:string;toPoint:string;localAuthority:string;titleReference:string;scope:string;performedWork:string;fenceType:string;totalInclGstCents:number;agreedEqualShare:boolean;noPriorClientPaymentConfirmed:boolean;neighbourPaidCents:number|null;notes:string;issueDate:string};
const clean=(s:string,limit=500)=>{if(typeof s!=="string"||s.length>limit||/\{\{|\}\}/.test(s))throw Error("Invalid fence detail.");return s.trim();};
const required=(s:string,limit=500)=>{const v=clean(s,limit);if(!v)throw Error("Complete the required fence details.");return v;};
const money=(n:number)=>{if(!Number.isSafeInteger(n)||n<0||n>100000000)throw Error("Invalid fence amount.");return centsToDollarString(n);};
const party=(p:FenceParty)=>({name:required(p.name),address:required(p.address),contact:clean(p.contact)||"Not provided",lotDp:clean(p.lotDp)||"Not provided"});

/** Confirmed 50/50 arrangement only. The invoice charges the named client A;
 * neighbour payment is evidence, never automatically deducted from A's share.
 * The original template carries full project costs and separate shares. */
export function fenceAgreedShares(totalInclGstCents:number,agreedEqualShare:boolean){
 const gross=totalInclGstCents;money(gross);if(!gross||agreedEqualShare!==true)throw Error("Enter the confirmed project price and cost sharing agreement.");
 if(gross%2!==0)throw Error("The equal shares differ by one cent. Confirm an explicit allocation before creating a fence document.");
 const share=gross/2,deposit=Math.round(share/2);
 return {total:splitInclusiveGst(gross),client:splitInclusiveGst(share),neighbourShareIncGstCents:share,clientDepositIncGstCents:deposit,clientFinalIncGstCents:share-deposit};
}
export type FenceQuoteDraft=Omit<FenceDraft,"performedWork"|"noPriorClientPaymentConfirmed"|"neighbourPaidCents">&{validUntil:string};
function normalizeFenceProject<T extends FenceQuoteDraft|FenceDraft>(input:T){
 if(input.business!=="emoro"||!/^[a-f0-9-]{32,36}$/i.test(input.jobId)||input.agreedEqualShare!==true)throw Error("Only a verified Emoro job with confirmed equal cost sharing is eligible.");
 const a=party(input.partyA),b=party(input.partyB);
 if(a.address.toLowerCase()===b.address.toLowerCase())throw Error("The adjoining property must be distinct.");
 if(!/^\d{1,4}(?:\.\d{1,2})?$/.test(input.lengthMetres)||Number(input.lengthMetres)<=0)throw Error("Enter a measured positive boundary length.");
 if(!/^\d{4}-\d{2}-\d{2}$/.test(input.issueDate)||!Number.isFinite(Date.parse(input.issueDate+"T00:00:00Z"))||new Date(input.issueDate+"T00:00:00Z").toISOString().slice(0,10)!==input.issueDate)throw Error("Invalid issue date.");
 const shares=fenceAgreedShares(input.totalInclGstCents,input.agreedEqualShare);
 const normalized={...input,partyA:a,partyB:b,alignment:required(input.alignment),fromPoint:required(input.fromPoint),toPoint:required(input.toPoint),localAuthority:clean(input.localAuthority)||"Not provided",titleReference:clean(input.titleReference)||"Not provided",scope:required(input.scope,4000),fenceType:required(input.fenceType),notes:clean(input.notes,4000)};
 return {draft:normalized,...shares};
}
export function reviewFenceDraft(input:FenceDraft){
 const project=normalizeFenceProject(input);
 if(input.noPriorClientPaymentConfirmed!==true)throw Error("Confirm no client payment was previously received. Existing deposits or stage payments need a verified balance review.");
 if(input.neighbourPaidCents!==null){money(input.neighbourPaidCents);if(input.neighbourPaidCents>project.neighbourShareIncGstCents)throw Error("Neighbour payment exceeds their agreed share.");}
 const normalized={...project.draft,performedWork:required(input.performedWork,5000)};
 return {...project,draft:normalized,amountDueIncGstCents:project.client.amountIncGstCents,reviewHash:createHash("sha256").update(JSON.stringify(normalized)).digest("hex")};
}
export function reviewFenceQuote(input:FenceQuoteDraft){
 const project=normalizeFenceProject(input);
 if(!/^\d{4}-\d{2}-\d{2}$/.test(input.validUntil)||!Number.isFinite(Date.parse(input.validUntil+"T00:00:00Z"))||new Date(input.validUntil+"T00:00:00Z").toISOString().slice(0,10)!==input.validUntil||input.validUntil<input.issueDate)throw Error("Invalid quotation validity date.");
 return {...project,reviewHash:createHash("sha256").update(JSON.stringify(project.draft)).digest("hex")};
}

/** Verified accepted-quote snapshot is the sole price authority for staged
 * fence invoices. Caller must load actual, confirmed receipts from the official
 * record. An ambiguous partial payment is review-only; never use neighbour funds. */
export function fenceAcceptedStageAmount(input:{quote:FenceQuoteDraft;reviewHash:string;acceptedQuoteNumber:string;accepted:boolean;stage:"deposit"|"final";clientPaidIncGstCents:number;neighbourPaidIncGstCents?:number;priorDepositInvoice:boolean;priorFinalInvoice:boolean}){
 const reviewed=reviewFenceQuote(input.quote);
 if(!input.accepted||!/^EMB_Q_\d{4,}$/.test(input.acceptedQuoteNumber)||input.reviewHash!==reviewed.reviewHash)throw Error("Accepted Fence quote identity or reviewed price is not verified.");
 money(input.clientPaidIncGstCents);
 if(input.priorFinalInvoice)throw Error("A final Fence invoice already exists. Review instead of duplicating.");
 if(input.stage==="deposit"){
  if(input.priorDepositInvoice||input.clientPaidIncGstCents!==0)throw Error("Deposit already invoiced or payment recorded. Review before issuing.");
  return {stage:input.stage,amount:splitInclusiveGst(reviewed.clientDepositIncGstCents),agreedClientShare:reviewed.client.amountIncGstCents};
 }
 if(input.stage!=="final"||!input.priorDepositInvoice||input.clientPaidIncGstCents!==reviewed.clientDepositIncGstCents)throw Error("Verify the exact client deposit and remaining balance before issuing a final Fence invoice.");
 return {stage:input.stage,amount:splitInclusiveGst(reviewed.clientFinalIncGstCents),agreedClientShare:reviewed.client.amountIncGstCents};

}

/** Exact replacement of the original's example work statements. Never assert
 * work performed just because the template has pre-written statements. */
const exampleTasks=[
 "Removal and disposal of existing boundary fencing along the full {{boundary_length_m}}m alignment.",
 "Supply and installation of structural timber fence posts set in concrete footings at approved spacing intervals.",
 "Supply and installation of {{fence_type}} fence panels to the full boundary length.",
 "All materials used are timber rated for outdoor use, suitable for long-term durability.",
 "Site cleared of all construction waste and timber offcuts upon completion.",
 "Final inspection completed — fence confirmed to be structurally sound, plumb, and installed to a professional standard.",
];
export function fenceInvoiceReplacements(input:FenceDraft,number:string,source:string):{requests:TextReplace[];review:ReturnType<typeof reviewFenceDraft>}{
 if(!/^EMB_INV_\d{4,}$/.test(number))throw Error("Invalid reserved Emoro invoice number.");
 const review=reviewFenceDraft(input),d=review.draft;
 // Replace the sample claims before replacing fields contained in them.
 const substitutions:[string,string][]=[...exampleTasks.map((token,index):[string,string]=>[token,index===0?d.performedWork:""]),
  ["COST SHARING — Fencing Act (Vic) Equal Contribution","AGREED COST SHARING"],
  ["{{neighbour_paid_status}}  ($ {{neighbour_paid_amount}})",d.neighbourPaidCents===null?"Payment not verified":`${d.neighbourPaidCents===review.neighbourShareIncGstCents?"Paid":"Confirmed paid"} ($ ${money(d.neighbourPaidCents)})`],
  ["client_name",d.partyA.name],["client_property_address",d.partyA.address],["invoice_number",number],["invoice_date",d.issueDate],["due_date",generalDueDate(d.issueDate)],
  ["{{client_lot_dp}}",d.partyA.lotDp],["{{client_contact}}",d.partyA.contact],["{{neighbour_name}}",d.partyB.name],["{{neighbour_property_address}}",d.partyB.address],["{{neighbour_lot_dp}}",d.partyB.lotDp],["{{neighbour_contact}}",d.partyB.contact],
  ["{{boundary_alignment}}",d.alignment],["{{boundary_length_m}}",d.lengthMetres],["{{boundary_from_point}}",d.fromPoint],["{{boundary_to_point}}",d.toPoint],["{{local_authority}}",d.localAuthority],["{{title_reference}}",d.titleReference],["{{job_description}}",`${d.scope}\nFence type: ${d.fenceType}`],
  ["total_cost_ex_gst",money(review.total.amountExGstCents)],["gst_amount",money(review.total.gstCents)],["total_cost_inc_gst",money(review.total.amountIncGstCents)],
  ["{{client_share_inc_gst}}",money(review.client.amountIncGstCents)],["{{neighbour_share_inc_gst}}",money(review.neighbourShareIncGstCents)],["{{amount_due_from_client}}",money(review.amountDueIncGstCents)],["{{notes}}",d.notes||"No additional notes."],
 ];
 if(!/BOUNDARY FENCE/.test(source)||!substitutions.every(([token])=>source.includes(token)))throw Error("Fence source template has changed; review the original before copying.");
 return {review,requests:substitutions.map(([text,replaceText])=>({replaceAllText:{containsText:{text,matchCase:true},replaceText}}))};
}
