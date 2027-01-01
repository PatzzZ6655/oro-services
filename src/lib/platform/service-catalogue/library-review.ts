import { createHash } from "node:crypto";
import type { Business } from "@/lib/jobs-app/types";
import { priceLibrarySelection,type PriceSelection,type PriceSnapshot,type ServiceVersion,type AttendanceSelection,type ItemSelection,type CustomSelection } from "./library";

export type PriceDocumentIdentity={orgId:string;business:Business;jobId:string;documentKind:"general_invoice"|"quote";asOf:string};
const record=(v:unknown)=>{if(!v||typeof v!=="object"||Array.isArray(v))throw new Error("Invalid pricing request.");return v as Record<string,unknown>;};
const list=(v:unknown,max:number)=>{if(!Array.isArray(v)||v.length>max)throw new Error("Invalid pricing entries.");return v;};
const str=(v:unknown,max:number)=>{if(typeof v!=="string"||!v.trim()||v.length>max)throw new Error("Invalid pricing text.");return v.trim();};
const optionalNumber=(v:unknown)=>{if(v===undefined)return undefined;if(typeof v!=="number"||!Number.isSafeInteger(v))throw new Error("Invalid pricing number.");return v;};
const requiredNumber=(v:unknown)=>{const n=optionalNumber(v);if(n===undefined)throw new Error("Price is required.");return n;};
const boolean=(v:unknown)=>{if(typeof v!=="boolean")throw new Error("Invalid GST choice.");return v;};
const stable=(value:unknown):unknown=>Array.isArray(value)?value.map(stable):value&&typeof value==="object"?Object.fromEntries(Object.entries(value as Record<string,unknown>).filter(([,v])=>v!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,stable(v)])):value;

/** Browser proposes only service IDs, time, quantity and explicit custom pricing. */
export function parseLibrarySelection(raw:unknown,identity:PriceDocumentIdentity):PriceSelection{
 const r=record(raw);
 if(r.orgId!==identity.orgId||r.billingEntity!==identity.business||r.asOf!==identity.asOf)throw new Error("Pricing identity or effective date has changed.");
 const attendances:AttendanceSelection[]=list(r.attendances,20).map(v=>{const a=record(v);return {attendanceId:str(a.attendanceId,100),serviceIds:list(a.serviceIds,100).map(id=>str(id,128)),plumbingMinutes:optionalNumber(a.plumbingMinutes),handymanMinutes:optionalNumber(a.handymanMinutes),materialsCostExGstCents:optionalNumber(a.materialsCostExGstCents),stockMaterialPriceExGstCents:optionalNumber(a.stockMaterialPriceExGstCents),nonStockMaterialCostExGstCents:optionalNumber(a.nonStockMaterialCostExGstCents)};});
 const items:ItemSelection[]=list(r.items,100).map(v=>{const item=record(v);return {serviceId:str(item.serviceId,128),quantity:str(item.quantity,20)};});
 const custom:CustomSelection[]=list(r.custom,50).map(v=>{const item=record(v);const unit=item.unit;if(unit!=="each"&&unit!=="linear_metre"&&unit!=="square_metre"&&unit!=="fixed")throw new Error("Invalid custom unit.");const description=str(item.description,300);if(/[\r\n\u0000-\u001f]/.test(description)||/\b(?:subtotal|amount due|total incl|gst amount)\b/i.test(description))throw new Error("Custom line description conflicts with invoice total labels.");return {description,unit,quantity:str(item.quantity,20),rateExGstCents:requiredNumber(item.rateExGstCents),gstApplicable:boolean(item.gstApplicable),reason:str(item.reason,500)};});
 return {orgId:identity.orgId,billingEntity:identity.business,asOf:identity.asOf,attendances,items,custom};
}

export function hashReviewedSnapshot(identity:PriceDocumentIdentity,snapshot:PriceSnapshot):string {
 return createHash("sha256").update(JSON.stringify(stable({identity,snapshot}))).digest("hex");
}

export function reviewLibraryPrice(identity:PriceDocumentIdentity,raw:unknown,versions:readonly ServiceVersion[]):{snapshot:PriceSnapshot;reviewHash:string}{
 if(!identity.orgId.trim()||!identity.jobId.trim()||!["emoro","emporo"].includes(identity.business)||!["general_invoice","quote"].includes(identity.documentKind))throw new Error("Invalid document identity.");
 const selection=parseLibrarySelection(raw,identity);
 const snapshot=priceLibrarySelection(selection,versions);
 const reviewHash=hashReviewedSnapshot(identity,snapshot);
 return {snapshot,reviewHash};
}
export function requireReviewedLibraryPrice(identity:PriceDocumentIdentity,raw:unknown,versions:readonly ServiceVersion[],reviewHash:unknown):PriceSnapshot{
 const current=reviewLibraryPrice(identity,raw,versions);
 if(typeof reviewHash!=="string"||reviewHash!==current.reviewHash)throw new Error("The reviewed pricing has changed. Review it again before creating the document.");
 return current.snapshot;
}

/** Current live pricing requires classified stock/non-stock amounts. Historic snapshot hashing remains unchanged. */
export function requireClassifiedLiveMaterials(identity:PriceDocumentIdentity,raw:unknown):void{
 const parsed=parseLibrarySelection(raw,identity);
 if(parsed.attendances.some(visit=>visit.materialsCostExGstCents!==undefined))throw new Error("Classify materials as stock or non-stock before reviewing a new document.");
}
