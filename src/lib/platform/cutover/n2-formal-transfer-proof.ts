/** Formal pre-approval evidence for the paired historical correction. No DB,
 * no external operations. The source observer and independent reviewer must
 * obtain the complete payload hashes from verified original Notion records. */
import {createHash} from "node:crypto";
import {prepareN2Transfer,type TransferEvidence} from "./n2-transfer-proof";
export type N2VerifiedContactPayload={
 id:string;business:"emporo";role:"customer"|"tenant"|"owner"|"neighbour"|"other";
 name:string;phone:string|null;email:string|null;company:string|null;officeAddress:string|null;notionCreatedAt:string;
};
export type N2FormalTransferItem={evidence:TransferEvidence;sourceCustomerPayloadSha256:string;sourceContactPayloadSha256:string};
const fail=(reason:string):never=>{throw Error("N2 formal transfer hold: "+reason)};
const hex=(s:string)=>/^[a-f0-9]{64}$/.test(s);
export const n2CanonicalId=(value:string)=>{const id=value.toLowerCase().replace(/-/g,"");if(!/^[a-f0-9]{32}$/.test(id))fail("invalid_identity");return id};
const digest=(data:unknown)=>createHash("sha256").update(JSON.stringify(data)).digest("hex");
export function canonicalN2ContactPayload(p:N2VerifiedContactPayload){
 if(p.business!=="emporo"||!["customer","tenant","owner","neighbour","other"].includes(p.role)||typeof p.name!=="string"||!p.name.trim())fail("invalid_contact_payload");
 for(const v of [p.phone,p.email,p.company,p.officeAddress])if(v!==null&&typeof v!=="string")fail("incomplete_contact_payload");
 const created=Date.parse(p.notionCreatedAt);if(!Number.isFinite(created))fail("missing_contact_source_creation");
 // Null and empty are distinct; all text is preserved exactly, not guessed.
 return {id:n2CanonicalId(p.id),business:p.business,role:p.role,name:p.name,phone:p.phone,email:p.email,company:p.company,officeAddress:p.officeAddress,notionCreatedAt:new Date(created).toISOString()};
}
export const n2ContactPayloadSha256=(p:N2VerifiedContactPayload)=>digest(canonicalN2ContactPayload(p));
export function prepareN2FormalTransferPair(input:{items:[N2FormalTransferItem,N2FormalTransferItem];customer:N2VerifiedContactPayload;contact:N2VerifiedContactPayload;now:string}){
 const customer=canonicalN2ContactPayload(input.customer),contact=canonicalN2ContactPayload(input.contact);
 const customerHash=n2ContactPayloadSha256(customer),contactHash=n2ContactPayloadSha256(contact);
 if(customer.role!=="customer"||contact.role==="customer"||customer.id===contact.id)fail("contact_roles");
 const paired=input.items.map(item=>{
   if(!hex(item.sourceCustomerPayloadSha256)||!hex(item.sourceContactPayloadSha256)||item.sourceCustomerPayloadSha256!==customerHash||item.sourceContactPayloadSha256!==contactHash)fail("source_contact_payload_mismatch");
   const itemPlan=prepareN2Transfer(item.evidence,input.now);
   const c=itemPlan.plan.relationChanges;
   if(c.attachCustomerId!==customer.id||c.attachContactId!==contact.id||c.contactRole!==contact.role)fail("contact_relation_mismatch");
   return {plan:itemPlan.plan,digest:itemPlan.digest};
 }).sort((a,b)=>a.plan.jobId.localeCompare(b.plan.jobId));
 if(new Set(paired.map(x=>x.plan.jobId)).size!==2||new Set(paired.map(x=>x.plan.quoteId)).size!==2||new Set(paired.flatMap(x=>[x.plan.jobId,x.plan.quoteId])).size!==4)fail("pair_identity_collision");
 const summary={items:paired,customerPayloadSha256:customerHash,contactPayloadSha256:contactHash};
 return {...summary,digest:digest(summary),requiresIndependentApproval:true as const};
}
