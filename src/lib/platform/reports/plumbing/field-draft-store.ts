import type { Query } from "@/lib/jobs/queries";
import type { Business } from "@/lib/jobs-app/types";
import { neonOnlyOn,notionExitGuardOn } from "@/lib/platform/cutover/flags";
import { blankPlumbingReportEditorDraft,parsePlumbingReportDraft } from "@/lib/platform/reports/plumbing/draft";
import { reportAgencyCompanyName } from "@/lib/platform/reports/plumbing/format";
import { MAX_REPORT_LOCATIONS,parseReportLocations } from "@/lib/platform/reports/plumbing/locations";
import { measurementFields,normalizeReportMeasurement } from "@/lib/platform/reports/plumbing/measurements";
import { reportMeasurementKinds,type ReportMeasurementKind,type PlumbingReportDraft } from "@/lib/platform/reports/plumbing/types";

export function fieldDraftEnabled(env:object=process.env):boolean {
 return (env as {PLATFORM_REPORT_FIELD_DRAFT_ENABLED?:string}).PLATFORM_REPORT_FIELD_DRAFT_ENABLED==="1"&&neonOnlyOn(env)&&notionExitGuardOn(env);
}
export type FieldDraftIdentity={orgId:"oro";business:Business;jobId:string;address:string;agencyCompanyName:string};
export type FieldDraftSummary={attendanceDate:string;revision:number;updatedAt:string};
export type SavedFieldDraft=FieldDraftSummary&{draft:PlumbingReportDraft};
const record=(value:unknown):Record<string,unknown>=>value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:{};
export function validAttendanceDate(value:unknown):value is string {
 if(typeof value!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
 const parsed=new Date(value+"T00:00:00Z");return Number.isFinite(parsed.getTime())&&parsed.toISOString().slice(0,10)===value&&value>="2000-01-01"&&value<="2100-12-31";
}
const owned=`EXISTS(SELECT 1 FROM platform.jobs j WHERE j.notion_id=$3 AND j.business=$2 AND coalesce(j.inactive,false)=false)`;
const key=(identity:FieldDraftIdentity)=>[identity.orgId,identity.business,identity.jobId];
type Row={attendance_date:string|Date;revision:number;updated_at:string|Date;draft_json?:unknown};
const dateString=(value:string|Date)=>value instanceof Date?value.toISOString().slice(0,10):String(value).slice(0,10);
const timestamp=(value:string|Date)=>value instanceof Date?value.toISOString():String(value);
function summary(row:Row):FieldDraftSummary{return {attendanceDate:dateString(row.attendance_date),revision:Number(row.revision),updatedAt:timestamp(row.updated_at)}}
export function bindFieldDraft(identity:FieldDraftIdentity,date:string,input:unknown):PlumbingReportDraft {
 return parsePlumbingReportDraft({...record(input),orgId:identity.orgId,billingEntity:identity.business,jobId:identity.jobId,propertySummary:identity.address,agencyCompanyName:reportAgencyCompanyName(identity.agencyCompanyName),inspectionDate:date});
}
export function emptyFieldDraft(identity:FieldDraftIdentity,date:string):PlumbingReportDraft {
 return bindFieldDraft(identity,date,{...blankPlumbingReportEditorDraft(),trade:identity.business==="emoro"?"handyman":"plumbing",explicitFormalOverride:identity.business==="emoro",selectedModules:["recommendations_compliance"]});
}
export async function listFieldDrafts(query:Query,identity:FieldDraftIdentity):Promise<FieldDraftSummary[]> {
 const rows=await query<Row>(`SELECT attendance_date::text,revision,updated_at FROM platform.job_report_drafts WHERE org_id=$1 AND business=$2 AND job_id=$3 AND ${owned} ORDER BY attendance_date DESC LIMIT 100`,key(identity));
 return rows.map(summary);
}
export async function readFieldDraft(query:Query,identity:FieldDraftIdentity,date:string):Promise<SavedFieldDraft|null> {
 const rows=await query<Row>(`SELECT attendance_date::text,revision,updated_at,draft_json FROM platform.job_report_drafts WHERE org_id=$1 AND business=$2 AND job_id=$3 AND attendance_date=$4::date AND ${owned}`,[...key(identity),date]);
 if(!rows[0])return null;
 const stored=record(rows[0].draft_json);
 if(stored.orgId!==identity.orgId||stored.billingEntity!==identity.business||stored.jobId!==identity.jobId||stored.inspectionDate!==date||stored.propertySummary!==identity.address||stored.agencyCompanyName!==reportAgencyCompanyName(identity.agencyCompanyName))throw Error("Saved field draft identity changed; manual review required.");
 return {...summary(rows[0]),draft:bindFieldDraft(identity,date,stored)};
}
/** Validate shapes and raw measurement values without demanding completed field work.
 * Blank location, result or notes may be saved; issuing a report uses stricter gates. */
export function fieldDraftInputProblem(input:unknown,identity:FieldDraftIdentity,date:string,allowedPhotoIds:ReadonlySet<string>):string|null{
 const raw=record(input);
 if(raw.orgId!==identity.orgId||raw.billingEntity!==identity.business||typeof raw.jobId!=="string"||raw.jobId.replace(/-/g,"").toLowerCase()!==identity.jobId.replace(/-/g,"").toLowerCase()||raw.inspectionDate!==date||raw.propertySummary!==identity.address||raw.agencyCompanyName!==reportAgencyCompanyName(identity.agencyCompanyName))return "Draft identity, address, agency or attendance date changed.";
 if(raw.trade!=="plumbing"&&raw.trade!=="handyman")return "Choose the trade.";
 const locationRows=raw.locationDetails??[];
 if(!Array.isArray(locationRows)||locationRows.length>MAX_REPORT_LOCATIONS)return "Invalid location records.";
 const locations=parseReportLocations(locationRows);
 const ids=new Set<string>();
 for(const [index,rowValue] of locationRows.entries()){
  const row=record(rowValue),location=locations[index];
  if(!location||typeof row.id!=="string"||row.id!==location.id||ids.has(location.id))return "Location record identity is invalid.";
  ids.add(location.id);
  if(!(reportMeasurementKinds as readonly unknown[]).includes(row.measurementKind))return "Choose a measurement type.";
  if(row.measurements!==undefined&&(!row.measurements||typeof row.measurements!=="object"||Array.isArray(row.measurements)))return "Invalid measurement values.";
  const fields=measurementFields[row.measurementKind as ReportMeasurementKind];
  if(Object.entries(record(row.measurements)).some(([key,value])=>normalizeReportMeasurement(value)===null||(!fields.some(field=>field.key===key)&&Boolean(normalizeReportMeasurement(value)))))return "Correct invalid measurement values before saving.";
 }
 if(!Array.isArray(raw.photos)||raw.photos.length>8)return "Select no more than eight existing job photos.";
 const used=new Set<string>();
 for(const photoValue of raw.photos){
  const photo=record(photoValue);
  if(typeof photo.fileId!=="string"||!allowedPhotoIds.has(photo.fileId)||used.has(photo.fileId))return "A photo is not a current, verified photo for this work order.";
  used.add(photo.fileId);
  if(photo.locationRecordId!==undefined&&photo.locationRecordId!==""&&(typeof photo.locationRecordId!=="string"||!ids.has(photo.locationRecordId)))return "A photo links to a missing location.";
 }
 return null;
}
export async function saveFieldDraft(query:Query,identity:FieldDraftIdentity,date:string,expectedRevision:number,draft:PlumbingReportDraft,actor:string):Promise<SavedFieldDraft|null>{
 if(!validAttendanceDate(date)||!Number.isSafeInteger(expectedRevision)||expectedRevision<0||expectedRevision>=2147483646||!actor.trim()||actor.length>320)throw Error("invalid draft revision");
 const bound=bindFieldDraft(identity,date,draft);
 const data=JSON.stringify(bound);
 if(new TextEncoder().encode(data).byteLength>240000)throw Error("draft too large");
 const rows=expectedRevision===0
 ? await query<Row>(`INSERT INTO platform.job_report_drafts(org_id,business,job_id,attendance_date,draft_json,updated_by) SELECT $1,$2,$3,$4::date,$5::jsonb,$6 WHERE ${owned} AND EXISTS(SELECT 1 FROM platform.jobs j WHERE j.notion_id=$3 AND j.business=$2 AND left(btrim(j.address),500)=$7) ON CONFLICT DO NOTHING RETURNING attendance_date::text,revision,updated_at,draft_json`,[...key(identity),date,data,actor,identity.address])
 : await query<Row>(`UPDATE platform.job_report_drafts SET draft_json=$5::jsonb,updated_by=$6,revision=revision+1,updated_at=now() WHERE org_id=$1 AND business=$2 AND job_id=$3 AND attendance_date=$4::date AND revision=$7 AND ${owned} AND EXISTS(SELECT 1 FROM platform.jobs j WHERE j.notion_id=$3 AND j.business=$2 AND left(btrim(j.address),500)=$8) RETURNING attendance_date::text,revision,updated_at,draft_json`,[...key(identity),date,data,actor,expectedRevision,identity.address]);
 return rows[0]?{...summary(rows[0]),draft:bindFieldDraft(identity,date,rows[0].draft_json)}:null;
}
