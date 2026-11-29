import "server-only";
import councilsJson from "../../../data/field-tools/councils.json";
import linksJson from "../../../data/field-tools/links.json";
import { councilChoices, type CouncilPack } from "@/lib/field-tools/lga";

export const councilPack = councilsJson as unknown as CouncilPack;

type LinkPack = {
  byda: {
    name: string;
    homepage: string;
    lodge_enquiry: string;
    how_to_lodge: string;
    guide_to_plans: string;
    phone_support: string;
    source_urls: string[];
  };
  bpc_compliance_certificates: {
    name: string;
    lodgement_portal_url: string;
    login_url: string;
    information_pages: string[];
    lookup_register: string;
    bpc_phone: string;
    source_urls: string[];
  };
  energy_safe_victoria: {
    name: string;
    homepage: string;
    emergencies: string;
    gas_emergencies: string;
    gasfitter_toolkit: string;
    source_urls: string[];
  };
  vicplan_property_report: {
    name: string;
    vicplan_map: string;
    using_vicplan: string;
    planning_property_report_info: string;
    how_to: string;
    source_urls: string[];
  };
};

export const linkPack = linksJson as unknown as LinkPack;

export type AlwaysLink = { label: string; url: string | null };

export type AlwaysGroup = {
  title: string;
  phone: string | null;
  note: string | null;
  links: AlwaysLink[];
  sourceUrl: string | null;
};

function first(urls: string[] | undefined): string | null {
  return urls?.find((url) => url.trim()) ?? null;
}

export function alwaysOnGroups(): AlwaysGroup[] {
  const byda = linkPack.byda;
  const bpc = linkPack.bpc_compliance_certificates;
  const energy = linkPack.energy_safe_victoria;
  const plan = linkPack.vicplan_property_report;
  return [
    {
      title: byda.name,
      phone: byda.phone_support,
      note: null,
      links: [
        { label: "BYDA", url: byda.homepage },
        { label: "Lodge an enquiry", url: byda.lodge_enquiry },
        { label: "How to lodge", url: byda.how_to_lodge },
        { label: "Guide to plans", url: byda.guide_to_plans },
      ],
      sourceUrl: first(byda.source_urls),
    },
    {
      title: "VBA / BPC compliance certificate",
      phone: bpc.bpc_phone,
      note: null,
      links: [
        { label: "VBA360", url: bpc.lodgement_portal_url },
        { label: "VBA360 sign-in", url: bpc.login_url },
        { label: "Compliance certificates", url: bpc.information_pages[0] ?? null },
        { label: "Compliance certificate requirements", url: bpc.information_pages[1] ?? null },
        { label: "Certificate register", url: bpc.lookup_register },
      ],
      sourceUrl: first(bpc.source_urls),
    },
    {
      title: energy.name,
      phone: null,
      note: null,
      links: [
        { label: "Energy Safe Victoria", url: energy.homepage },
        { label: "Gasfitter toolkit", url: energy.gasfitter_toolkit },
        { label: "Gas emergencies", url: energy.gas_emergencies },
        { label: "Emergencies", url: energy.emergencies },
      ],
      sourceUrl: first(energy.source_urls),
    },
    {
      title: plan.name,
      phone: null,
      note: plan.how_to,
      links: [
        { label: "Open VicPlan", url: plan.vicplan_map },
        { label: "Using VicPlan", url: plan.using_vicplan },
        { label: "Planning property report", url: plan.planning_property_report_info },
      ],
      sourceUrl: first(plan.source_urls),
    },
  ];
}

export function metroCouncilChoices(): { lgaCode: string; name: string }[] {
  return councilChoices(councilPack);
}
