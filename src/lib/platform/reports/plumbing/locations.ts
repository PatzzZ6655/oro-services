import { isPlumbingReportModuleId, reportModuleAppliesToTrade } from "@/lib/platform/reports/plumbing/modules";
import { measurementFields, normalizeReportMeasurement } from "@/lib/platform/reports/plumbing/measurements";
import { reportCheckResults,reportPriorities,reportMeasurementKinds,type PlumbingReportDraft,type ReportLocationDetail,type ReportMeasurementKind,type ReportCheckResult,type ReportPriority } from "@/lib/platform/reports/plumbing/types";

export const MAX_REPORT_LOCATIONS=24;
const asRecord=(x:unknown):Record<string,unknown>=>x&&typeof x==="object"&&!Array.isArray(x)?x as Record<string,unknown>:{};
const text=(x:unknown,max:number)=>typeof x==="string"?x.trim().slice(0,max):"";
const validId=(x:unknown):x is string=>typeof x==="string"&&/^[A-Za-z0-9_-]{1,80}$/.test(x);
export function locationLabel(record:ReportLocationDetail):string {return [record.level,record.area,record.element].filter(Boolean).join(" / ")||"Unspecified location";}
export function locationGroup(record:ReportLocationDetail):string {return [record.level,record.area].filter(Boolean).join(" / ")||"Location not recorded";}
export function locationScopes(draft:PlumbingReportDraft){
 return [...draft.selectedModules.filter(id=>id!=="recommendations_compliance"&&id!=="specialist_partner_referral"&&reportModuleAppliesToTrade(id,draft.trade)),...(draft.generalScopeConfirmed?["general" as const]:[])];
}
export function blankReportLocation(id:string,moduleId:ReportLocationDetail["moduleId"]):ReportLocationDetail {
 return {id,moduleId,level:"",area:"",element:"",observation:"",measurementKind:"none",measurements:{},noPhotoReason:""};
}
export function parseReportLocations(value:unknown):ReportLocationDetail[]{
 if(!Array.isArray(value))return [];
 return value.slice(0,MAX_REPORT_LOCATIONS).map((item,index)=>{
   const row=asRecord(item);
   const kind=(reportMeasurementKinds as readonly unknown[]).includes(row.measurementKind)?row.measurementKind as ReportMeasurementKind:"none";
   const result=(reportCheckResults as readonly unknown[]).includes(row.result)?row.result as ReportCheckResult:undefined;
   const values=asRecord(row.measurements);
   return {
    id:validId(row.id)?row.id:`draft-location-${index+1}`,
    moduleId:row.moduleId==="general"||isPlumbingReportModuleId(row.moduleId)?row.moduleId:"",
    level:text(row.level,60),area:text(row.area,120),element:text(row.element,120),observation:text(row.observation,2500),
    result,priority:result==="issue_noted"&&(reportPriorities as readonly unknown[]).includes(row.priority)?row.priority as ReportPriority:undefined,
    measurementKind:kind,measurements:Object.fromEntries(measurementFields[kind].flatMap(field=>{const value=normalizeReportMeasurement(values[field.key]);return value?[[field.key,value]]:[]})),
    noPhotoReason:text(row.noPhotoReason,500),
   };
 });
}
export function locationMeasurements(record:ReportLocationDetail):string[]{
 return measurementFields[record.measurementKind].flatMap(field=>record.measurements[field.key]?[ `${field.label}: ${record.measurements[field.key]} ${field.unit} (approx.)` ]:[]);
}
/** Validate actual supplied records, not a lossy normalized copy. No photos are invented. */
export function reportLocationProblems(draft:PlumbingReportDraft,rawDetails:unknown=draft.locationDetails,rawPhotos:unknown=draft.photos):string[]{
 if(draft.reportMode!=="formal")return [];
 const problems:string[]=[];
 if(rawDetails!==undefined&&!Array.isArray(rawDetails))return ["Invalid location records."];
 const raw=(rawDetails??[]) as unknown[];
 if(raw.length>MAX_REPORT_LOCATIONS)return ["Too many location records."];
 const records=parseReportLocations(raw);
 const ids=new Set<string>(),scopes=locationScopes(draft);
 const photos=Array.isArray(rawPhotos)?rawPhotos.map(asRecord):[];
 for(const [index,record] of records.entries()){
   const row=asRecord(raw[index]),label=`Record ${index+1}`;
   if(!validId(row.id)||ids.has(record.id)){problems.push(`${label}: invalid or duplicate record identity.`);continue;}
   ids.add(record.id);
   if(!record.moduleId||!scopes.includes(record.moduleId as typeof scopes[number]))problems.push(`${label}: select a relevant scope.`);
   if(!record.area||!record.element||!record.observation||!record.result)problems.push(`${label}: enter area, element, observation and result.`);
   if(!(reportMeasurementKinds as readonly unknown[]).includes(row.measurementKind))problems.push(`${label}: invalid measurement type.`);
   const fields=measurementFields[record.measurementKind];
   const values=asRecord(row.measurements);
   if(row.measurements!==undefined&&(!row.measurements||typeof row.measurements!=="object"||Array.isArray(row.measurements)))problems.push(`${label}: invalid measurement data.`);
   if(Object.entries(values).some(([key,val])=>normalizeReportMeasurement(val)===null||(!fields.some(field=>field.key===key)&&Boolean(normalizeReportMeasurement(val)))))problems.push(`${label}: enter positive measurements in the stated units or leave blank.`);
   const linked=photos.some(photo=>photo.locationRecordId===record.id&&typeof photo.fileId==="string"&&/^[A-Za-z0-9_-]{8,80}$/.test(photo.fileId));
   if(!linked&&!record.noPhotoReason)problems.push(`${label}: link a site photo or record why it is unavailable.`);
 }
 for(const photo of photos)if(photo.locationRecordId!==undefined&&photo.locationRecordId!==""&&(!validId(photo.locationRecordId)||!ids.has(photo.locationRecordId)))problems.push("A photo is linked to a missing location record.");
 for(const id of ["fence_gate_condition","building_defects"] as const)if(draft.selectedModules.includes(id)&&Object.values(draft.checkResults?.[id]??{}).some(result=>["observed","issue_noted","rectified","satisfactory"].includes(result))&&!records.some(record=>record.moduleId===id))problems.push(`Add a location record for the ${id==="fence_gate_condition"?"fence / gate":"building defect"} assessment.`);
 return problems;
}
