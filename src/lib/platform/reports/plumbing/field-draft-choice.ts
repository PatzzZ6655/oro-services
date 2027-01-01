import type { PlumbingReportDraft, ReportPurpose } from "./types";

/** New attendance only. A changed/late-arriving saved draft always wins.
 * No Report is deliberately not a stored report type: skipping creates no draft,
 * changes no job and never removes a previously saved report. */
export function chooseFieldReportDraft(draft:PlumbingReportDraft,revision:number,purpose?:ReportPurpose):PlumbingReportDraft {
  if(!Number.isSafeInteger(revision)||revision<0)throw Error("The report version could not be verified.");
  if(revision>0)return draft;
  if(purpose!=="service"&&purpose!=="assessment")throw Error("No saved report for this date. Choose the report type to start.");
  return {...draft,reportPurpose:purpose,reportLayout:undefined,explicitFormalOverride:true,reportMode:"formal"};
}
