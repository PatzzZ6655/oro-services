import type { ReportMeasurementKind } from "@/lib/platform/reports/plumbing/types";

export const measurementFields: Record<ReportMeasurementKind,readonly {key:string;label:string;unit:"mm"|"m"}[]> = {
 none:[],
 fence:[{key:"length",label:"Affected length",unit:"m"},{key:"height",label:"Height",unit:"m"}],
 crack:[{key:"length",label:"Crack length",unit:"mm"},{key:"width",label:"Crack width",unit:"mm"}],
 opening:[{key:"length",label:"Opening length",unit:"mm"},{key:"width",label:"Opening width",unit:"mm"},{key:"diameter",label:"Round opening diameter",unit:"mm"}],
 other:[{key:"length",label:"Length",unit:"mm"},{key:"width",label:"Width",unit:"mm"},{key:"height",label:"Height",unit:"mm"}],
};
/** A blank measurement is unknown, not zero; unit is supplied by the fixed definition. */
export function normalizeReportMeasurement(value:unknown):string|null {
  if(value===undefined||value===null)return "";
  if(typeof value!=="string")return null;
  const trimmed=value.trim();
  if(!trimmed)return "";
  if(!/^\d{1,7}(?:\.\d{1,4})?$/.test(trimmed)||Number(trimmed)<=0||Number(trimmed)>1_000_000)return null;
  return trimmed;
}
