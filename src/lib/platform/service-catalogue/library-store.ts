import { splitInclusiveGst } from "./money";
import type { Query } from "@/lib/jobs/queries";
import { catalogueAsOf, initialServiceVersions, type Rate, type ServiceVersion } from "./library";
import type { Business } from "@/lib/jobs-app/types";
import type { ServiceCatalogueItem,TradeCategory } from "./types";

type Row={org_id:string;service_id:string;version:number;effective_from:string;service_name:string;aliases:string[];catalogue_brand:Business;trade_category:TradeCategory;active:boolean;public_visible:boolean;rate_spec:unknown;source_ref:string;approved_by:string;approval_ref:string};
export type ApprovedRateRecord=ServiceVersion&{approvedBy:string;approvalRef:string};

function object(value:unknown):Record<string,unknown>{
 if(value===null||typeof value!=="object"||Array.isArray(value))throw new Error("Invalid rate specification.");
 return value as Record<string,unknown>;
}
function integer(value:unknown,min=0,max=100000000):number{
 if(typeof value!=="number"||!Number.isSafeInteger(value)||value<min||value>max)throw new Error("Invalid rate number.");
 return value;
}
function text(value:unknown,max:number):string{
 if(typeof value!=="string"||!value.trim()||value.length>max)throw new Error("Invalid catalogue text.");
 return value;
}
function bool(value:unknown):boolean{
 if(typeof value!=="boolean")throw new Error("Invalid rate boolean.");
 return value;
}

export function validatedRate(value:unknown,row:Pick<ServiceVersion,"orgId"|"serviceId"|"catalogueBrand"|"trade">):Rate{
 const rate=object(value);
 if(rate.kind==="quote_required")return {kind:"quote_required"};
 if(rate.kind==="indicative"){
   const minIncGstCents=integer(rate.minIncGstCents,1),maxIncGstCents=integer(rate.maxIncGstCents,minIncGstCents);
   return {kind:"indicative",minIncGstCents,maxIncGstCents};
 }
 if(rate.kind==="quantity"){
   const unit=rate.unit;
   if(unit!=="each"&&unit!=="linear_metre"&&unit!=="square_metre"&&unit!=="fixed")throw new Error("Invalid quantity unit.");
   return {kind:"quantity",unit,rateExGstCents:integer(rate.rateExGstCents,1),gstApplicable:bool(rate.gstApplicable)};
 }
 if(rate.kind==="timed"){
   const s=object(rate.service);
   if(s.orgId!==row.orgId||s.serviceId!==row.serviceId||s.business!==row.catalogueBrand||s.tradeCategory!==row.trade||s.billingUnit!=="hour"||s.sameVisitEligible!==true||s.active!==true||row.trade==="specialist_partner")throw new Error("Timed tariff identity is invalid.");
   const includedMinutes=integer(s.includedMinutes,1,1440),incrementMinutes=integer(s.incrementMinutes,1,1440);
   if(includedMinutes%incrementMinutes!==0)throw new Error("Included minutes must align with the billing increment.");
   const service:ServiceCatalogueItem={orgId:row.orgId,serviceId:row.serviceId,business:row.catalogueBrand,tradeCategory:row.trade,billingUnit:"hour",sameVisitEligible:true,active:true,priceListWording:text(s.priceListWording,4000),quotationWording:text(s.quotationWording,4000),taxInvoiceWording:text(s.taxInvoiceWording,4000),standardRateExGstCents:integer(s.standardRateExGstCents,1),includedMinutes,incrementMinutes,additionalRateExGstCents:integer(s.additionalRateExGstCents,1),gstApplicable:bool(s.gstApplicable),indicativeRangeMinExGstCents:null,indicativeRangeMaxExGstCents:null,sortOrder:integer(s.sortOrder,0,1000000)};
   if(s.additionalRateIncGstCents!==undefined){
     const inc=integer(s.additionalRateIncGstCents,1);
     if(!service.gstApplicable||splitInclusiveGst(inc).amountExGstCents!==service.additionalRateExGstCents)throw new Error("Inclusive rate does not match the exact net component.");
     service.additionalRateIncGstCents=inc;
   }
   if(s.actualTimeOnly!==undefined){
     if(s.actualTimeOnly!==true||row.trade!=="handyman"||includedMinutes!==incrementMinutes||service.standardRateExGstCents!==service.additionalRateExGstCents||service.additionalRateIncGstCents!==undefined)throw new Error("Invalid actual-time tariff.");
     service.actualTimeOnly=true;
   }
   if(s.standaloneMinimum!==undefined){
     const standalone=object(s.standaloneMinimum);
     const duration=integer(standalone.includedMinutes,incrementMinutes,1440), amount=integer(standalone.standardRateExGstCents,1);
     if(service.actualTimeOnly!==true||duration%incrementMinutes!==0||amount<(duration/incrementMinutes)*service.additionalRateExGstCents!)throw new Error("Invalid standalone minimum.");
     service.standaloneMinimum={includedMinutes:duration,standardRateExGstCents:amount};
   }
   return {kind:"timed",service};
 }
 throw new Error("Unsupported rate type.");
}

export function validatedVersion(row:ApprovedRateRecord):ApprovedRateRecord{
 if(!/^[a-z0-9][a-z0-9_-]{1,127}$/.test(row.serviceId)||!["emoro","emporo"].includes(row.catalogueBrand)||!["plumbing","handyman","specialist_partner"].includes(row.trade))throw new Error("Invalid service identity.");
 text(row.orgId,160);text(row.name,200);text(row.source,500);text(row.approvedBy,320);text(row.approvalRef,160);
 if(!Array.isArray(row.aliases)||row.aliases.length>50)throw new Error("Invalid service aliases.");
 row.aliases.forEach(alias=>text(alias,3000));
 bool(row.active);bool(row.public);
 const rate=validatedRate(row.rate,row);
 if(row.public&&(!row.active||rate.kind==="quote_required"))throw new Error("Unpriced or inactive services cannot be published.");
 // Catalogue selector verifies date, version, scope; no date coercion.
 catalogueAsOf([row],row.orgId,row.effectiveFrom);
 return {...row,aliases:[...row.aliases],rate};
}
/** Builds the initial private library from the latest reviewed candidates, not their
 * historical fixture versions. An operator separately approves the exact rows
 * and effective date. No IO, publication or implicit seed is performed here. */
export function buildInitialInternalLibrarySeed(effectiveDate:string,approvedBy:string,approvalRef:string):ApprovedRateRecord[]{
 if(effectiveDate<"2027-01-01")throw new Error("The initial library cannot be backdated.");
 const candidates=catalogueAsOf(initialServiceVersions,"oro",effectiveDate);
 if(candidates.length!==36||candidates.filter(r=>r.rate.kind==="quote_required").length!==30)throw new Error("Initial service inventory requires review.");
 return candidates.map(row=>validatedVersion({
  ...structuredClone(row),version:1,effectiveFrom:effectiveDate,public:false,approvedBy,approvalRef,
  source:row.rate.kind==="quote_required"?"Internal service category only; no standard price approved":
    row.serviceId==="emp-plumb-general-first-hour"?"Owner-confirmed ordinary plumbing tariff; initial private library":
    row.rate.kind==="timed"&&row.rate.service.actualTimeOnly?"Owner-confirmed handyman standalone and combined tariff; initial private library":
    "Existing catalogue rate copied into initial private library",
 })).sort((a,b)=>a.serviceId.localeCompare(b.serviceId));
}

function decode(row:Row):ApprovedRateRecord{
 const base={orgId:row.org_id,serviceId:row.service_id,version:row.version,effectiveFrom:row.effective_from,name:row.service_name,aliases:row.aliases,catalogueBrand:row.catalogue_brand,trade:row.trade_category,active:row.active,public:row.public_visible,source:row.source_ref,approvedBy:row.approved_by,approvalRef:row.approval_ref};
 return validatedVersion({...base,rate:validatedRate(row.rate_spec,base)});
}

/** If the enabled library has no active versions or cannot be read, fail closed.
 * No production route uses this candidate until separate migration/feature approval. */
export async function loadLibraryVersions(query:Query,orgId:string,date:string):Promise<ApprovedRateRecord[]>{
 text(orgId,160);
 catalogueAsOf([],orgId,date);
 const rows=await query<Row>(`SELECT org_id,service_id,version,effective_from::text AS effective_from,service_name,aliases,catalogue_brand,trade_category,active,public_visible,rate_spec,source_ref,approved_by,approval_ref
 FROM platform.service_catalogue WHERE org_id=$1 AND effective_from<=$2::date ORDER BY service_id,version`,[orgId,date]);
 if(rows.some(r=>r.org_id!==orgId))throw new Error("Catalogue scope mismatch.");
 const decoded=rows.map(decode);
 if(!catalogueAsOf(decoded,orgId,date).length)throw new Error("The price library is unavailable or empty.");
 return decoded;
}

/** Library-only append primitive. Caller must hold a verified authorization and
 * derive orgId/actor from session, never from untrusted request JSON. No HTTP write route. */
export async function appendApprovedVersion(query:Query,authorizedOrgId:string,record:ApprovedRateRecord):Promise<void>{
 if(record.orgId!==authorizedOrgId)throw new Error("Catalogue scope mismatch.");
 const row=validatedVersion(record);
 const inserted=await query<{version:number}>(`INSERT INTO platform.service_catalogue(org_id,service_id,version,effective_from,service_name,aliases,catalogue_brand,trade_category,active,public_visible,rate_spec,source_ref,approved_by,approval_ref)
 VALUES($1,$2,$3,$4::date,$5,$6::text[],$7,$8,$9,$10,$11::jsonb,$12,$13,$14) RETURNING version`,[row.orgId,row.serviceId,row.version,row.effectiveFrom,row.name,row.aliases,row.catalogueBrand,row.trade,row.active,row.public,JSON.stringify(row.rate),row.source,row.approvedBy,row.approvalRef]);
 if(inserted.length!==1||inserted[0]!.version!==row.version)throw new Error("Catalogue append was not verified.");
}
