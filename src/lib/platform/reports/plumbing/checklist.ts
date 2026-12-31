import { plumbingReportModules } from "@/lib/platform/reports/plumbing/modules";
import { reportCheckResults, type PlumbingReportDraft, type PlumbingReportModuleId } from "@/lib/platform/reports/plumbing/types";

export const CLOSEOUT_MODULE = "recommendations_compliance" as const;

/** Prompts for recording the actual job, not instructions to perform work outside scope or competence. */
const guidance: Partial<Record<PlumbingReportModuleId, Record<string,string>>> = {
  leak_investigation: {
    investigationNotes: "Record reported location, visible signs, affected areas and any accessible source observed.",
    meterPressureIsolation: "Record which of meter, pressure and isolation checks were actually performed, readings and units, or why not.",
    moistureFindings: "Note location, visible moisture, actual reading if taken, and what remains uncertain.",
  },
  blocked_drain_cctv: {
    blockageNotes: "Record affected fixture or drain, location if known, and access available.",
    clearanceMethod: "Record method actually used and whether normal drainage was restored or remains restricted.",
    cctvFindings: "Record camera availability, observed pipe condition and location; mark Not tested if no CCTV was performed.",
  },
  hot_water_service: {
    unitType: "Record unit type and accessible identifying details; do not guess unknown model or fuel type.",
    ageCondition: "Record visible leaks, corrosion, age if known and observed operating condition.",
    temperingPtr: "Record accessible valve observations and any checks actually performed within your licence and scope.",
    repairOrReplace: "Explain whether repair, replacement, further assessment or specialist referral is recommended and why.",
  },
  fixtures_tapware_toilet: {
    tapware: "Record affected taps, visible leaks, operation and relevant fittings.",
    cisternToilet: "Record applicable fill, flush and visible connection observations.",
    flexiHoses: "Record accessible hose and connection condition, corrosion, leakage or other visible concerns.",
    trapsSeals: "Record relevant accessible waste connections, seals and any visible leakage.",
  },
  stormwater_roof_gutter: {
    roofFlashing: "Record only safely observable flashing and adjoining areas. No unsafe access is required.",
    boxGutters: "Record visible debris, ponding or overflow where safely observable; note any access restriction.",
    downpipesStormwater: "Record visible connections, drainage or discharge concerns and access restrictions.",
  },
  fence_gate_condition: {
    locationExtent:"Identify the fence section, approximate extent and accessible viewing location; do not assume legal boundary ownership.",
    alignmentCondition:"Record visible direction of lean, damaged panels, gaps or deformation. Note what could not be seen.",
    postsConnections:"Describe observable post, base and connection condition, including visible decay or corrosion. Do not disturb or load an unstable fence.",
    gateAccess:"Record accessible gate operation and any visible access or safety concern. Do not operate unsafe components.",
  },
  building_defects: {
    affectedArea:"Identify the affected beam, wall, ceiling or other element, room and visible extent. Record only what is safely accessible.",
    visibleCracking:"Describe visible crack location, pattern and approximate extent; include a measurement only if safely obtained. No conclusion on structural adequacy.",
    associatedSigns:"Record visible deformation, dampness, changes or damage and any areas that could not be accessed. Do not infer the cause.",
    riskReferral:"Record immediate visible concerns, any limitation communicated, and recommended qualified specialist review where needed. Do not certify structural safety.",
  },
  recommendations_compliance: {
    verification: "Record what was verified after the work, including the relevant operation or leakage result. For assessment only, record Not applicable or Not tested as appropriate.",
    handover: "Record any remaining defect, access restriction, unsafe condition, or next action communicated. Do not claim the whole property is safe.",
  },
};
export function checklistGuide(moduleId: PlumbingReportModuleId,key:string):string|undefined {
  return guidance[moduleId]?.[key];
}
export function isChecklistField(moduleId:PlumbingReportModuleId,key:string):boolean {
  return Boolean(checklistGuide(moduleId,key));
}
export function reportChecklist(draft:PlumbingReportDraft) {
  if(draft.reportMode!=="formal") return {total:0,reviewed:0,limited:0,missing:[],closeoutSelected:false,scopeReviewed:false,hasTechnicalScope:false,ready:false};
  const closeoutSelected=draft.selectedModules.includes(CLOSEOUT_MODULE);
  const selected = new Set(draft.selectedModules);
  const hasTechnicalScope=plumbingReportModules.some(module=>selected.has(module.id)&&module.id!==CLOSEOUT_MODULE&&module.fields.some(field=>isChecklistField(module.id,field.key)));
  const scopeReviewed=hasTechnicalScope||draft.generalScopeConfirmed===true;
  // Mandatory closeout is independently recognised even for old drafts, without
  // rewriting their selected scope or retroactively changing standalone PDFs.
  const checks = plumbingReportModules.filter(module=>selected.has(module.id)||module.id===CLOSEOUT_MODULE)
    .flatMap(module=>module.fields.filter(field=>isChecklistField(module.id,field.key)).map(field=>{
      const result = selected.has(module.id)?draft.checkResults?.[module.id]?.[field.key]:undefined;
      const validResult=(reportCheckResults as readonly unknown[]).includes(result);
      const note=draft.sections[module.id]?.[field.key]?.trim()??"";
      const needsNote=(result==="observed"||result==="issue_noted")&&(!note||/^(not recorded|unknown|n\/a|none)$/i.test(note));
      const reviewed=validResult&&!needsNote;
      return {moduleId:module.id,key:field.key,label:field.label,reviewed,needsNote,limited:reviewed&&["not_tested","not_accessed","not_applicable"].includes(result!)};
    }));
  const missing=checks.filter(check=>!check.reviewed);
  return {total:checks.length,reviewed:checks.length-missing.length,limited:checks.filter(check=>check.limited).length,missing,closeoutSelected,scopeReviewed,hasTechnicalScope,ready:closeoutSelected&&scopeReviewed&&missing.length===0};
}
