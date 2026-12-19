import type { Business } from "@/lib/jobs-app/types";
import type { LibraryBusiness } from "@/lib/jobs-app/notes-library";

export type PriceIndexRow = {
  workType: string;
  business: LibraryBusiness;
  keywords: string[];
  sampleCount: number;
  avgExGst: number;
  avgIncGst: number;
  minAmount: number;
  maxAmount: number;
  medianAmount: number;
};

export type PriceHint = {
  workType: string;
  sampleCount: number;
  avgExGst: number;
  avgIncGst: number;
  minAmount: number;
  maxAmount: number;
  medianAmount: number;
  text: string;
};

/** Snapshot of ORO Price Index "Summary by work type", with averages from in-stats Index rows. */
export const priceIndexSnapshot: readonly PriceIndexRow[] = [
  { workType: "Appliance supply & install (rangehood, oven, fridge)", business: "both", keywords: ["appliance", "rangehood", "oven", "fridge"], sampleCount: 4, avgExGst: 806.46, avgIncGst: 887.1, minAmount: 385, maxAmount: 1900, medianAmount: 470.41 },
  { workType: "Dishwasher replacement", business: "both", keywords: ["dishwasher"], sampleCount: 1, avgExGst: 769, avgIncGst: 845.9, minAmount: 769, maxAmount: 769, medianAmount: 769 },
  { workType: "Shower / bathroom rebuild (waterproofing + retile)", business: "both", keywords: ["shower rebuild", "bathroom rebuild", "waterproof", "retile", "bathroom renovation"], sampleCount: 5, avgExGst: 13948.95, avgIncGst: 15343.84, minAmount: 9750, maxAmount: 18636.36, medianAmount: 14363.64 },
  { workType: "Shower base repair / fill", business: "both", keywords: ["shower base", "shower tray"], sampleCount: 4, avgExGst: 335.66, avgIncGst: 369.23, minAmount: 205, maxAmount: 518.82, medianAmount: 309.41 },
  { workType: "Shower regrout / reseal / mould treatment", business: "both", keywords: ["regrout", "reseal", "silicone", "mould", "mold"], sampleCount: 7, avgExGst: 704.52, avgIncGst: 774.98, minAmount: 297.95, maxAmount: 1337.5, medianAmount: 662 },
  { workType: "Vanity replace / repair", business: "both", keywords: ["vanity"], sampleCount: 4, avgExGst: 850.46, avgIncGst: 935.5, minAmount: 510.91, maxAmount: 1150, medianAmount: 870.45 },
  { workType: "Cabinetry repair (hinges, drawers)", business: "both", keywords: ["cabinet", "hinge", "drawer"], sampleCount: 2, avgExGst: 732.13, avgIncGst: 805.35, minAmount: 504, maxAmount: 960.26, medianAmount: 732.13 },
  { workType: "Decking repair / oiling", business: "both", keywords: ["deck", "decking", "oiling"], sampleCount: 2, avgExGst: 1066.64, avgIncGst: 1173.3, minAmount: 539.64, maxAmount: 1593.64, medianAmount: 1066.64 },
  { workType: "Door / gate / lock hardware", business: "both", keywords: ["door", "gate", "lock", "latch"], sampleCount: 17, avgExGst: 882.15, avgIncGst: 970.36, minAmount: 192, maxAmount: 6545.45, medianAmount: 315.2 },
  { workType: "Flooring / trim repair", business: "both", keywords: ["flooring", "carpet", "floorboard"], sampleCount: 6, avgExGst: 549.24, avgIncGst: 604.16, minAmount: 230.91, maxAmount: 1625, medianAmount: 246.5 },
  { workType: "Window & blinds (safety anchors, blinds, frames)", business: "both", keywords: ["window", "blind", "curtain", "anchor"], sampleCount: 17, avgExGst: 312.06, avgIncGst: 343.27, minAmount: 90.91, maxAmount: 976.9, medianAmount: 290.91 },
  { workType: "Blocked drain / sewer clearing", business: "both", keywords: ["blocked drain", "sewer", "blockage"], sampleCount: 1, avgExGst: 6800, avgIncGst: 7480, minAmount: 6800, maxAmount: 6800, medianAmount: 6800 },
  { workType: "Stormwater / subgrade drainage works", business: "both", keywords: ["stormwater", "drainage"], sampleCount: 4, avgExGst: 2636.5, avgIncGst: 2900.15, minAmount: 250, maxAmount: 6200, medianAmount: 2048 },
  { workType: "Exhaust fan / power outlet", business: "both", keywords: ["exhaust fan", "power outlet", "powerpoint"], sampleCount: 1, avgExGst: 150, avgIncGst: 165, minAmount: 150, maxAmount: 150, medianAmount: 150 },
  { workType: "Fence repair / replacement", business: "both", keywords: ["fence", "fencing", "paling"], sampleCount: 3, avgExGst: 379.17, avgIncGst: 417.09, minAmount: 278.18, maxAmount: 556.36, medianAmount: 302.98 },
  { workType: "Inspection / compliance check only", business: "both", keywords: ["compliance", "minimum standards"], sampleCount: 2, avgExGst: 644.75, avgIncGst: 709.23, minAmount: 120, maxAmount: 1169.5, medianAmount: 644.75 },
  { workType: "Multi-item repair bundle (mixed trades)", business: "both", keywords: ["maintenance package", "multi trade"], sampleCount: 82, avgExGst: 1516.41, avgIncGst: 1668.05, minAmount: 136.36, maxAmount: 15450, medianAmount: 454.79 },
  { workType: "Clothesline replacement", business: "both", keywords: ["clothesline"], sampleCount: 2, avgExGst: 900, avgIncGst: 990, minAmount: 900, maxAmount: 900, medianAmount: 900 },
  { workType: "Gardening / tree trimming / rubbish removal", business: "both", keywords: ["garden", "tree trimming", "green waste"], sampleCount: 2, avgExGst: 512.73, avgIncGst: 564, minAmount: 500, maxAmount: 525.45, medianAmount: 512.73 },
  { workType: "Eaves / external lining repair", business: "both", keywords: ["eaves"], sampleCount: 1, avgExGst: 462.5, avgIncGst: 508.75, minAmount: 462.5, maxAmount: 462.5, medianAmount: 462.5 },
  { workType: "Plaster / skirting / ceiling / painting repairs", business: "both", keywords: ["plaster", "ceiling", "painting"], sampleCount: 11, avgExGst: 550.09, avgIncGst: 605.1, minAmount: 163.64, maxAmount: 1272.22, medianAmount: 409.09 },
  { workType: "Gas fitting / gas appliance (cooktop, heater, leak)", business: "both", keywords: ["gas fitting", "cooktop", "gas leak", "gas heater"], sampleCount: 8, avgExGst: 1079.09, avgIncGst: 1187, minAmount: 280, maxAmount: 2541, medianAmount: 807 },
  { workType: "Hot water system - repair/service", business: "both", keywords: ["hot water repair", "hot water service"], sampleCount: 6, avgExGst: 460.86, avgIncGst: 506.95, minAmount: 136.36, maxAmount: 669.09, medianAmount: 474.93 },
  { workType: "Hot water system - replace/install", business: "both", keywords: ["hot water replace", "hot water install", "new hot water"], sampleCount: 2, avgExGst: 2444.85, avgIncGst: 2689.34, minAmount: 2444.85, maxAmount: 2444.85, medianAmount: 2444.85 },
  { workType: "Inspection / diagnosis (plumbing)", business: "both", keywords: ["plumbing inspection", "leak investigation", "odour"], sampleCount: 2, avgExGst: 296, avgIncGst: 325.6, minAmount: 285, maxAmount: 307, medianAmount: 296 },
  { workType: "Leak / pipe / trap repair (general plumbing)", business: "both", keywords: ["pipe leak", "trap", "plumbing leak"], sampleCount: 12, avgExGst: 1088.13, avgIncGst: 1196.94, minAmount: 163.64, maxAmount: 7200, medianAmount: 438.62 },
  { workType: "New-build plumbing & drainage package", business: "both", keywords: ["new build plumbing", "rough in", "fit off"], sampleCount: 5, avgExGst: 18792.73, avgIncGst: 20672, minAmount: 8863.64, maxAmount: 35800, medianAmount: 17800 },
  { workType: "Tap / mixer - repair or replace", business: "both", keywords: ["tap", "mixer", "dripping tap"], sampleCount: 9, avgExGst: 263.29, avgIncGst: 289.62, minAmount: 181, maxAmount: 363.64, medianAmount: 272.25 },
  { workType: "Toilet repair / replace", business: "both", keywords: ["toilet", "cistern"], sampleCount: 3, avgExGst: 430.7, avgIncGst: 473.78, minAmount: 326.06, maxAmount: 618, medianAmount: 348.05 },
  { workType: "Gutter / roof repair or clean", business: "both", keywords: ["gutter", "downpipe", "roof repair"], sampleCount: 2, avgExGst: 534.87, avgIncGst: 588.35, minAmount: 297.73, maxAmount: 772, medianAmount: 534.87 },
  { workType: "Roof / subfloor ventilation", business: "both", keywords: ["roof vent", "subfloor vent"], sampleCount: 1, avgExGst: 954.55, avgIncGst: 1050, minAmount: 954.55, maxAmount: 954.55, medianAmount: 954.55 },
  { workType: "Brick / masonry restoration", business: "both", keywords: ["brick", "masonry"], sampleCount: 1, avgExGst: 227.27, avgIncGst: 250, minAmount: 227.27, maxAmount: 227.27, medianAmount: 227.27 },
  { workType: "Tiling / paving / concrete", business: "both", keywords: ["tiling", "paving", "concrete"], sampleCount: 3, avgExGst: 1467.49, avgIncGst: 1614.24, minAmount: 222.48, maxAmount: 2250, medianAmount: 1930 },
];

function money(value: number): string {
  return value.toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function tokens(value: string): string[] {
  return value.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length >= 3);
}

export function priceHintText(row: PriceIndexRow): string {
  const samples = row.sampleCount === 1 ? "1 past job" : `${row.sampleCount} past jobs`;
  return `Price reference for ${row.workType}: average $${money(row.avgExGst)} ex GST ($${money(row.avgIncGst)} inc GST), range $${money(row.minAmount)} to $${money(row.maxAmount)}, ${samples}. This does not change the amount you type.`;
}

export function matchPriceIndex(text: string, rows: readonly PriceIndexRow[], business: Business | "" = ""): PriceHint | null {
  const haystack = text.toLowerCase();
  if (!haystack.trim()) return null;
  const words = new Set(tokens(text));
  let best: { row: PriceIndexRow; score: number } | null = null;
  for (const row of rows) {
    if (business && row.business !== "both" && row.business !== business) continue;
    let score = 0;
    if (haystack.includes(row.workType.toLowerCase())) score += 8;
    for (const keyword of row.keywords) {
      const needle = keyword.toLowerCase();
      if (needle.includes(" ") ? haystack.includes(needle) : words.has(needle) || haystack.includes(needle)) {
        score += needle.length >= 6 ? 3 : 2;
      }
    }
    for (const word of tokens(row.workType)) {
      if (words.has(word)) score += 1;
    }
    if (score <= 0) continue;
    if (!best || score > best.score || (score === best.score && row.sampleCount > best.row.sampleCount)) {
      best = { row, score };
    }
  }
  if (!best || best.score < 2) return null;
  return {
    workType: best.row.workType,
    sampleCount: best.row.sampleCount,
    avgExGst: best.row.avgExGst,
    avgIncGst: best.row.avgIncGst,
    minAmount: best.row.minAmount,
    maxAmount: best.row.maxAmount,
    medianAmount: best.row.medianAmount,
    text: priceHintText(best.row),
  };
}
