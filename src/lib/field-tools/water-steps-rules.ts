/** Water and gas checklist rules. Update the handbook fees each July. */

export const feeYear = "2026-27";
export const feeReview = "Replace these figures from the July handbooks.";

export const yvwHandbook = "Yarra Valley Water Pricing Handbook 2026/27, Edition 4, August 2026, Table 21 and Table 22";
export const sewHandbook = "South East Water 2026-27 Pricing Handbook, Version 1.3, 23 November 2026, Table 8 and Table 16";
export const sewGuide = "South East Water Sewer Servicing Guide, reviewed January 2015";

/** Sourced lodging window. Yarra Valley Water’s 7-day web figure was not in the handbook, so the shorter sourced window is used. */
export const asConstructedBusinessDays = 5;

export const portals = {
  yvwPlans: "https://www.yvw.com.au/help-advice/develop-build/water-and-sewerage-plans",
  yvwConnect: "https://www.yvw.com.au/connect",
  yvwBuild: "https://www.yvw.com.au/help-advice/sewerage/building-near-sewerage-infrastructure",
  sewInfo: "https://southeastwater.com.au/building-and-development/builders-and-plumbers/propertyconnect/",
  sewApp: "https://secureapp.southeastwater.com.au/PropertyConnect/",
  byda: "https://www.byda.com.au/",
  bydaLodge: "https://www.byda.com.au/contact/",
  vba: "https://vba360.vba.vic.gov.au/",
  ausnet: "https://www.ausnetservices.com.au/gas/connections/how-to-get-connected",
  ausnetCheck: "https://www.ausnetservices.com.au/en/Gas/Connections/Street-listing-database",
  multinet: "https://www.multinetgas.com.au/scr-new",
  multinetCheck: "https://www.multinetgas.com.au/is-gas-available",
  agn: "https://www.australiangasnetworks.com.au/gas-connections/the-process/gas-connection-request",
  agnCheck: "https://www.australiangasnetworks.com.au/gas-connections/the-process/is-gas-available",
} as const;

export const authorities = [
  { id: "yvw", label: "Yarra Valley Water", portal: "easyACCESS" },
  { id: "sew", label: "South East Water", portal: "PropertyConnect" },
  { id: "other", label: "Another retailer", portal: "Retailer site" },
] as const;

export type AuthorityId = (typeof authorities)[number]["id"];

export const scenarios = [
  { id: "plan", label: "Property service plan or asset information" },
  { id: "meter", label: "New or extra water meter" },
  { id: "two-lot", label: "2-lot subdivision" },
  { id: "sewer", label: "Sewer connection to the main" },
  { id: "lpod", label: "Stormwater legal point of discharge" },
  { id: "build-over", label: "Build over or near an easement" },
  { id: "gas", label: "Gas connection or meter move" },
  { id: "trench", label: "Trenching and Before You Dig" },
] as const;

export type ScenarioId = (typeof scenarios)[number]["id"];

export type StepRule = {
  id: string;
  title: string;
  who: string;
  portalLabel: string;
  portalUrl: string | null;
  documents: string[];
  fee: string | null;
  feeSource: string | null;
  timeframe: string | null;
  timeframeSource: string | null;
};

const yvwPortal = { label: "Yarra Valley Water easyACCESS", url: portals.yvwConnect };
const sewPortal = { label: "South East Water PropertyConnect", url: portals.sewApp };

function portal(authority: AuthorityId): { label: string; url: string | null } {
  if (authority === "yvw") return yvwPortal;
  if (authority === "sew") return sewPortal;
  return { label: "Water retailer", url: null };
}

export function stepsFor(authority: AuthorityId, scenario: ScenarioId): StepRule[] {
  const apply = portal(authority);
  const planFee = authority === "yvw" ? "$91.28 residential sewer application, includes the property sewerage plan" : authority === "sew" ? "$36.60 property sewerage plan, or $26.33 asset information plan" : null;
  const planSource = authority === "yvw" ? yvwHandbook : authority === "sew" ? sewHandbook : null;
  const planTime = authority === "sew" ? "The sewer guide says plans are usually received within two days." : null;
  const meterFee = authority === "yvw" ? "$175.28 for a 20 mm drinking-water meter and install, plus $337.72 for the 20 mm drinking-water connection" : authority === "sew" ? "$248.72 per 20 mm digital meter" : null;
  const meterSource = authority === "yvw" || authority === "sew" ? (authority === "yvw" ? yvwHandbook : sewHandbook) : null;
  const buildFee = authority === "yvw" ? "$107.96 build over easement application" : authority === "sew" ? "$218.38 to build over a South East Water asset or easement" : null;
  const sewerFee = authority === "yvw" ? "$91.28 residential sewer connection application, includes the property sewerage plan. A new house connection branch is also $91.28." : authority === "sew" ? "$83.97 single residential assessment for sewer availability" : null;

  const byda: StepRule = {
    id: "byda",
    title: "Lodge a Before You Dig enquiry before you excavate",
    who: "Before You Dig Australia",
    portalLabel: "BYDA",
    portalUrl: portals.bydaLodge,
    documents: ["Site address", "Work description", "When you expect to dig"],
    fee: "Free plans. Phone support 1100.",
    feeSource: "https://www.byda.com.au/",
    timeframe: null,
    timeframeSource: null,
  };

  if (scenario === "plan") {
    return [
      {
        id: "order-plan",
        title: "Order the property sewerage plan or asset information",
        who: apply.label,
        portalLabel: apply.label,
        portalUrl: authority === "yvw" ? portals.yvwPlans : authority === "sew" ? portals.sewInfo : null,
        documents: ["Street address", "What you need the plan for"],
        fee: planFee,
        feeSource: planSource,
        timeframe: planTime,
        timeframeSource: planTime ? sewGuide : null,
      },
      {
        id: "read-plan",
        title: "Read the tie, offset, invert and depth before you dig",
        who: "Plumber on site",
        portalLabel: apply.label,
        portalUrl: apply.url,
        documents: ["The plan from the retailer"],
        fee: null,
        feeSource: null,
        timeframe: null,
        timeframeSource: null,
      },
      byda,
    ];
  }

  if (scenario === "meter") {
    return [
      {
        id: "apply-meter",
        title: "Apply for the new or extra meter",
        who: apply.label,
        portalLabel: apply.label,
        portalUrl: authority === "yvw" ? portals.yvwConnect : apply.url,
        documents: ["Address", "Meter size", "Whether drinking water, recycled water, or both"],
        fee: meterFee,
        feeSource: meterSource,
        timeframe: null,
        timeframeSource: null,
      },
      {
        id: "pit",
        title: "Confirm the meter location and any pit or lock the retailer requires",
        who: apply.label,
        portalLabel: apply.label,
        portalUrl: apply.url,
        documents: ["Site plan showing the meter position"],
        fee: authority === "yvw" ? "Meter pits are actual cost in the 20 mm table. A meter lock is $30.20." : null,
        feeSource: authority === "yvw" ? yvwHandbook : null,
        timeframe: null,
        timeframeSource: null,
      },
      byda,
    ];
  }

  if (scenario === "two-lot") {
    return [
      {
        id: "services",
        title: "Apply for separate water and sewer services for both lots",
        who: apply.label,
        portalLabel: apply.label,
        portalUrl: apply.url,
        documents: ["Proposed plan of subdivision", "Existing meter arrangement"],
        fee: authority === "yvw" ? "$91.28 residential water and sewer connection application, includes the property sewerage plan. The application to add a connection to an existing meter group is $0.00." : authority === "sew" ? "$214.72 single residential Notice of Agreement, plus sewer and meter fees for each new service." : null,
        feeSource: authority === "other" ? null : authority === "yvw" ? yvwHandbook : sewHandbook,
        timeframe: null,
        timeframeSource: null,
      },
      {
        id: "meters",
        title: "Order a meter for each lot that needs one",
        who: apply.label,
        portalLabel: apply.label,
        portalUrl: apply.url,
        documents: ["Lot layout"],
        fee: meterFee,
        feeSource: meterSource,
        timeframe: null,
        timeframeSource: null,
      },
      byda,
      asConstructed(authority),
    ];
  }

  if (scenario === "sewer") {
    return [
      {
        id: "plan",
        title: "Get the sewer plan and find the property connection",
        who: apply.label,
        portalLabel: apply.label,
        portalUrl: authority === "yvw" ? portals.yvwPlans : authority === "sew" ? portals.sewInfo : null,
        documents: ["Address"],
        fee: planFee,
        feeSource: planSource,
        timeframe: planTime,
        timeframeSource: planTime ? sewGuide : null,
      },
      {
        id: "pic",
        title: "Apply for consent to connect and wait for the PIC number",
        who: apply.label,
        portalLabel: apply.label,
        portalUrl: apply.url,
        documents: ["Drainage design", "Fees paid"],
        fee: sewerFee,
        feeSource: authority === "other" ? null : authority === "yvw" ? yvwHandbook : sewHandbook,
        timeframe: authority === "sew" ? "South East Water does not issue a sewer PIC until the sewer and water fees are paid." : null,
        timeframeSource: authority === "sew" ? sewGuide : null,
      },
      byda,
      {
        id: "connect",
        title: "Connect only at the approved point",
        who: "Licensed plumber",
        portalLabel: apply.label,
        portalUrl: apply.url,
        documents: ["PIC or consent", "Sewer plan"],
        fee: null,
        feeSource: null,
        timeframe: null,
        timeframeSource: null,
      },
      asConstructed(authority),
    ];
  }

  if (scenario === "lpod") {
    return [
      {
        id: "council",
        title: "Apply to the council for the legal point of discharge",
        who: "Council",
        portalLabel: "Council legal point of discharge page",
        portalUrl: null,
        documents: ["Site plan", "Stormwater proposal"],
        fee: null,
        feeSource: null,
        timeframe: null,
        timeframeSource: null,
      },
      {
        id: "keep-ref",
        title: "Record the council consent before you drain to that point",
        who: "Council",
        portalLabel: "Council",
        portalUrl: null,
        documents: ["Legal point of discharge consent"],
        fee: null,
        feeSource: null,
        timeframe: null,
        timeframeSource: null,
      },
    ];
  }

  if (scenario === "build-over") {
    return [
      {
        id: "apply-build",
        title: "Apply for consent to build over or near the asset or easement",
        who: apply.label,
        portalLabel: apply.label,
        portalUrl: authority === "yvw" ? portals.yvwBuild : apply.url,
        documents: ["Architectural plans", "Footing detail", "Sewer plan"],
        fee: buildFee,
        feeSource: authority === "other" ? null : authority === "yvw" ? yvwHandbook : sewHandbook,
        timeframe: null,
        timeframeSource: null,
      },
      {
        id: "conditions",
        title: "Build only to the conditions on the consent",
        who: apply.label,
        portalLabel: apply.label,
        portalUrl: apply.url,
        documents: ["Build-over consent"],
        fee: authority === "sew" ? "CCTV is $1,039.43 per inspection. Traffic management for a build-over CCTV is $1,471.98." : authority === "yvw" ? "CCTV is actual cost." : null,
        feeSource: authority === "other" ? null : authority === "yvw" ? yvwHandbook : sewHandbook,
        timeframe: null,
        timeframeSource: null,
      },
    ];
  }

  if (scenario === "gas") {
    return [
      {
        id: "which-gas",
        title: "Confirm the gas distributor and whether a new connection is still allowed",
        who: "AusNet, Multinet or Australian Gas Networks",
        portalLabel: "Distributor street check",
        portalUrl: portals.ausnetCheck,
        documents: ["Address", "Whether this is a new home that needed a planning permit"],
        fee: null,
        feeSource: null,
        timeframe: null,
        timeframeSource: null,
      },
      {
        id: "apply-gas",
        title: "Apply for the connection or meter move with that distributor",
        who: "Gas distributor",
        portalLabel: "Distributor connection request",
        portalUrl: portals.ausnet,
        documents: ["Load", "Meter location", "Site plan"],
        fee: null,
        feeSource: null,
        timeframe: null,
        timeframeSource: null,
      },
      byda,
    ];
  }

  return [
    byda,
    {
      id: "mark",
      title: "Mark the plans on the ground before the machine starts",
      who: "Plumber on site",
      portalLabel: "BYDA",
      portalUrl: portals.byda,
      documents: ["BYDA plans", "Water retailer asset plan"],
      fee: null,
      feeSource: null,
      timeframe: null,
      timeframeSource: null,
    },
  ];
}

function asConstructed(authority: AuthorityId): StepRule {
  return {
    id: "as-con",
    title: "Lodge the as-constructed sanitary drainage plan",
    who: authority === "yvw" ? "Yarra Valley Water" : authority === "sew" ? "South East Water" : "Water retailer",
    portalLabel: authority === "sew" ? "PropertyConnect" : authority === "yvw" ? "easyACCESS" : "Water retailer",
    portalUrl: authority === "sew" ? portals.sewApp : authority === "yvw" ? portals.yvwConnect : null,
    documents: ["Consent plan marked up at 1:500", "New and altered drains and fixtures", "Vent and overflow relief"],
    fee: null,
    feeSource: null,
    timeframe: `Within ${asConstructedBusinessDays} business days after the sanitary work is installed or altered.`,
    timeframeSource: sewGuide,
  };
}

export function gasPortal(distributor: "ausnet" | "multinet" | "agn"): { check: string; apply: string; label: string } {
  if (distributor === "multinet") return { check: portals.multinetCheck, apply: portals.multinet, label: "Multinet" };
  if (distributor === "agn") return { check: portals.agnCheck, apply: portals.agn, label: "Australian Gas Networks" };
  return { check: portals.ausnetCheck, apply: portals.ausnet, label: "AusNet" };
}
