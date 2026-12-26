import { SPECIALIST_LEAK_RANGE_LABEL, type PlumbingReportModuleDef, type PlumbingReportModuleId } from "@/lib/platform/reports/plumbing/types";

export const STANDARD_INSPECTION_LIMITATIONS = [
  "This report records a non-invasive visual inspection of accessible areas only.",
  "Concealed pipework, inaccessible cavities, and underground services were not opened or excavated.",
  "Moisture readings, where noted, are indicative and are not a substitute for invasive investigation.",
  "Recommendations describe the next practical step. They are not a compliance certificate.",
].join(" ");

export const SPECIALIST_REFERRAL_WORDING =
  `If a concealed supply leak still needs pinpointing, a specialist electronic leak detection partner can be engaged. Indicative range ${SPECIALIST_LEAK_RANGE_LABEL}, depending on the detection equipment required. Remedial repair is quoted separately after the leak is located.`;

export const plumbingReportModules: readonly PlumbingReportModuleDef[] = [
  {
    id: "leak_investigation",
    title: "Leak Investigation",
    summary: "Meter / pressure / isolation checks and moisture findings.",
    optional: false,
    defaultEnabledForPlumbing: true,
    fields: [
      {
        key: "investigationNotes",
        label: "Leak investigation",
        defaultValue: "Accessible wet areas, fittings, and visible pipework were inspected for signs of leakage.",
        multiline: true,
      },
      {
        key: "meterPressureIsolation",
        label: "Meter / pressure / isolation checks",
        defaultValue: "The water meter, isolation valves, and available pressure points were checked where access allowed.",
        multiline: true,
      },
      {
        key: "moistureFindings",
        label: "Moisture findings",
        defaultValue: "Moisture readings were taken at accessible surfaces adjoining the reported leak area.",
        multiline: true,
      },
    ],
  },
  {
    id: "blocked_drain_cctv",
    title: "Blocked Drain and CCTV",
    summary: "Hydro-jetter / eel clearance, CCTV camera findings, and root or pipe condition.",
    optional: false,
    defaultEnabledForPlumbing: false,
    fields: [
      {
        key: "blockageNotes",
        label: "Blocked drain",
        defaultValue: "The reported drain was accessed and the blockage location was confirmed where inspection points allowed.",
        multiline: true,
      },
      {
        key: "clearanceMethod",
        label: "Hydro-jetter / eel clearance",
        defaultValue: "Clearance was attempted with the method suited to the pipe and access, such as an eel or hydro-jetter.",
        multiline: true,
      },
      {
        key: "cctvFindings",
        label: "CCTV camera findings and root / pipe condition",
        defaultValue: "Where a camera could be introduced, the visible pipe condition, joints, and any root intrusion were noted.",
        multiline: true,
      },
    ],
  },
  {
    id: "hot_water_service",
    title: "Hot Water Service",
    summary: "Unit type, age and condition, tempering / PTR valve, and replacement versus repair.",
    optional: false,
    defaultEnabledForPlumbing: false,
    fields: [
      {
        key: "unitType",
        label: "Hot water unit type",
        defaultValue: "The installed hot water unit type was identified from the accessible appliance and labels.",
        multiline: true,
      },
      {
        key: "ageCondition",
        label: "Age / condition",
        defaultValue: "Visible age, corrosion, leaks, and general condition of the unit were noted.",
        multiline: true,
      },
      {
        key: "temperingPtr",
        label: "Tempering / PTR valve",
        defaultValue: "The tempering valve and PTR valve were checked where they were accessible.",
        multiline: true,
      },
      {
        key: "repairOrReplace",
        label: "Replacement vs repair assessment",
        defaultValue: "Repair is suitable only if the unit remains serviceable. Replacement is recommended if the vessel or major components are at the end of service life.",
        multiline: true,
      },
    ],
  },
  {
    id: "fixtures_tapware_toilet",
    title: "Fixtures, Tapware and Toilet",
    summary: "Tapware, cistern / toilet, flexi hoses, traps and seals.",
    optional: false,
    defaultEnabledForPlumbing: false,
    fields: [
      {
        key: "tapware",
        label: "Tapware",
        defaultValue: "Accessible tapware was checked for drips, stiffness, and worn washers or cartridges.",
        multiline: true,
      },
      {
        key: "cisternToilet",
        label: "Cistern / toilet",
        defaultValue: "The cistern fill, flush, and pan connection were checked for leaks or incomplete flushing.",
        multiline: true,
      },
      {
        key: "flexiHoses",
        label: "Flexi hoses",
        defaultValue: "Visible flexible hoses were checked for corrosion, kinks, and weeping connections.",
        multiline: true,
      },
      {
        key: "trapsSeals",
        label: "Traps and seals",
        defaultValue: "Accessible traps, waste fittings, and seals were checked for leaks and perishing.",
        multiline: true,
      },
    ],
  },
  {
    id: "stormwater_roof_gutter",
    title: "Stormwater, Roof and Gutter",
    summary: "Roof flashing, box gutters, downpipes and stormwater drainage.",
    optional: false,
    defaultEnabledForPlumbing: false,
    fields: [
      {
        key: "roofFlashing",
        label: "Roof flashing",
        defaultValue: "Accessible roof flashings adjoining the reported area were visually checked.",
        multiline: true,
      },
      {
        key: "boxGutters",
        label: "Box gutters",
        defaultValue: "Box gutters were checked for ponding, debris, and overflow where they could be seen safely.",
        multiline: true,
      },
      {
        key: "downpipesStormwater",
        label: "Downpipes and stormwater drainage",
        defaultValue: "Downpipes and accessible stormwater drainage points were checked for blockage or discharge issues.",
        multiline: true,
      },
    ],
  },
  {
    id: "specialist_partner_referral",
    title: "Specialist Partner Referral",
    summary: `Optional specialist leak detection partner referral. Indicative range ${SPECIALIST_LEAK_RANGE_LABEL}.`,
    optional: true,
    defaultEnabledForPlumbing: false,
    fields: [
      {
        key: "referralNotes",
        label: "Specialist leak detection partner referral",
        defaultValue: SPECIALIST_REFERRAL_WORDING,
        multiline: true,
      },
      {
        key: "indicativeRange",
        label: "Indicative specialist range",
        defaultValue: SPECIALIST_LEAK_RANGE_LABEL,
        multiline: false,
      },
    ],
  },
  {
    id: "recommendations_compliance",
    title: "Recommendations and Limitations",
    summary: "Works completed, next-step recommendations, and the standard non-invasive inspection disclaimer.",
    optional: false,
    defaultEnabledForPlumbing: true,
    fields: [
      {
        key: "worksCompleted",
        label: "Works completed",
        defaultValue: "Attendance, inspection, and any completed plumbing works are recorded in this report.",
        multiline: true,
      },
      {
        key: "nextSteps",
        label: "Next-step recommendations",
        defaultValue: "Further work should be approved before it starts, especially if concealed damage is later confirmed.",
        multiline: true,
      },
      {
        key: "limitations",
        label: "Standard non-invasive inspection limitations / disclaimer",
        defaultValue: STANDARD_INSPECTION_LIMITATIONS,
        multiline: true,
      },
    ],
  },
];

const moduleById = new Map(plumbingReportModules.map((module) => [module.id, module]));

export function plumbingReportModule(id: PlumbingReportModuleId): PlumbingReportModuleDef {
  const found = moduleById.get(id);
  if (!found) throw new Error(`Unknown plumbing report module: ${id}`);
  return found;
}

export function isPlumbingReportModuleId(value: unknown): value is PlumbingReportModuleId {
  return typeof value === "string" && moduleById.has(value as PlumbingReportModuleId);
}

export function defaultSelectedModules(trade: "plumbing" | "handyman"): PlumbingReportModuleId[] {
  if (trade === "handyman") return [];
  return plumbingReportModules.filter((module) => module.defaultEnabledForPlumbing).map((module) => module.id);
}

export function defaultModuleSections(): Record<string, Record<string, string>> {
  const sections: Record<string, Record<string, string>> = {};
  for (const module of plumbingReportModules) {
    const fields: Record<string, string> = {};
    for (const field of module.fields) fields[field.key] = field.defaultValue;
    sections[module.id] = fields;
  }
  return sections;
}

export function plumbingReportModuleIds(): PlumbingReportModuleId[] {
  return plumbingReportModules.map((module) => module.id);
}
