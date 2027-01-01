import { requireService } from "@/lib/platform/service-catalogue/catalogue";
import {
  CONSUMABLES_INCLUDED_LIMIT_CENTS,
  MATERIALS_ALLOWANCE_PERCENT,
  applyPercentCents,
  assertCents,
  centsToDollarString,
  formatHoursLabel,
  formatMinutesLabel,
  gstOnCents,
  roundUpToIncrement,
  withGst,
  splitInclusiveGst,
} from "@/lib/platform/service-catalogue/money";
import { defaultServiceCatalogue } from "@/lib/platform/service-catalogue/seed";
import type {
  IndicativeRangeQuote,
  InvoiceLine,
  PriceVisitInput,
  PriceVisitResult,
  ServiceCatalogueItem,
  TradeCategory,
} from "@/lib/platform/service-catalogue/types";

function line(
  partial: Omit<InvoiceLine, "gstCents" | "amountIncGstCents">,
): InvoiceLine {
  return { ...partial, ...withGst(partial.amountExGstCents, partial.gstApplicable) };
}

function totals(lines: readonly InvoiceLine[]) {
  const subtotalExGstCents = lines.reduce((sum, item) => sum + item.amountExGstCents, 0);
  const gstCents = lines.reduce((sum, item) => sum + item.gstCents, 0);
  return {
    subtotalExGstCents,
    gstCents,
    totalIncGstCents: subtotalExGstCents + gstCents,
  };
}

function pickPrimary(items: readonly ServiceCatalogueItem[]): ServiceCatalogueItem {
  return items.slice().sort((a, b) => {
    const rate = (b.standardRateExGstCents ?? 0) - (a.standardRateExGstCents ?? 0);
    if (rate !== 0) return rate;
    const included = (b.includedMinutes ?? 0) - (a.includedMinutes ?? 0);
    if (included !== 0) return included;
    return a.serviceId.localeCompare(b.serviceId);
  })[0]!;
}

function timedMinutes(
  input: PriceVisitInput,
  group: "plumbing" | "handyman",
  hasOtherTimedGroup: boolean,
): number {
  const specific = group === "plumbing" ? input.plumbingOnSiteMinutes : input.handymanOnSiteMinutes;
  if (specific !== undefined) return specific;
  if (!hasOtherTimedGroup && input.totalOnSiteMinutes !== undefined) return input.totalOnSiteMinutes;
  throw new Error(
    hasOtherTimedGroup
      ? `Provide ${group}OnSiteMinutes when plumbing and handyman share a visit.`
      : "Provide totalOnSiteMinutes for a timed visit.",
  );
}

function priceTimedGroup(
  items: readonly ServiceCatalogueItem[],
  onSiteMinutes: number,
  trade: Extract<TradeCategory, "plumbing" | "handyman">,
  combinedWithPlumbing = false,
): { lines: InvoiceLine[]; billedMinutes: number } {
  if (items.length === 0) return { lines: [], billedMinutes: 0 };

  const increment = items[0]!.incrementMinutes;
  const billedMinutes = roundUpToIncrement(onSiteMinutes, increment);
  if(items.some(item=>item.actualTimeOnly===true)){
    const first=items[0]!;
    if(trade!=="handyman"||first.additionalRateExGstCents===null||items.some(item=>item.actualTimeOnly!==true||item.includedMinutes!==increment||item.incrementMinutes!==increment||item.additionalRateExGstCents!==first.additionalRateExGstCents||item.standardRateExGstCents!==item.additionalRateExGstCents||item.additionalRateIncGstCents!==undefined||item.gstApplicable!==first.gstApplicable||item.standaloneMinimum?.includedMinutes!==first.standaloneMinimum?.includedMinutes||item.standaloneMinimum?.standardRateExGstCents!==first.standaloneMinimum?.standardRateExGstCents))throw new Error("Incompatible actual-time tariffs. Review separately.");
    const standalone=first.standaloneMinimum;
    if(standalone&&(!Number.isSafeInteger(standalone.includedMinutes)||standalone.includedMinutes<increment||standalone.includedMinutes%increment!==0||!Number.isSafeInteger(standalone.standardRateExGstCents)||standalone.standardRateExGstCents<(standalone.includedMinutes/increment)*first.additionalRateExGstCents))throw new Error("Invalid standalone minimum.");
    if(standalone&&!combinedWithPlumbing){
      const minimum=line({kind:"handyman_labour",tradeCategory:trade,label:`Handyman Labour (standalone, first ${standalone.includedMinutes} mins minimum)`,amountExGstCents:standalone.standardRateExGstCents,gstApplicable:first.gstApplicable});
      const extraMinutes=Math.max(0,billedMinutes-standalone.includedMinutes);
      const lines=[minimum];
      if(extraMinutes>0)lines.push(line({kind:"additional_time",tradeCategory:trade,label:`Additional Handyman Time (${extraMinutes} mins @ $${centsToDollarString(first.additionalRateExGstCents)} / ${increment} min${first.gstApplicable?" ex GST":""})`,amountExGstCents:(extraMinutes/increment)*first.additionalRateExGstCents,gstApplicable:first.gstApplicable}));
      return {billedMinutes,lines};
    }
    return {billedMinutes,lines:[line({kind:"handyman_labour",tradeCategory:trade,label:`Handyman Labour (${billedMinutes} mins @ $${centsToDollarString(first.additionalRateExGstCents)} / ${increment} min${first.gstApplicable?" ex GST":""})`,amountExGstCents:(billedMinutes/increment)*first.additionalRateExGstCents,gstApplicable:first.gstApplicable})]};
  }
  const primary = pickPrimary(items);
  const included = primary.includedMinutes ?? 60;
  const additionalRate = primary.additionalRateExGstCents;
  if (primary.standardRateExGstCents === null || additionalRate === null) {
    throw new Error(`Timed service ${primary.serviceId} is missing a rate.`);
  }

  const lines: InvoiceLine[] = [];

  for (const item of items) {
    if (item.standardRateExGstCents === null || item.includedMinutes === null) {
      throw new Error(`Timed service ${item.serviceId} is missing a minimum fee.`);
    }
    lines.push(
      line({
        kind: trade === "handyman" ? "handyman_labour" : "task_minimum",
        serviceId: item.serviceId,
        tradeCategory: trade,
        label: item.taxInvoiceWording.includes("Minimum")
          ? item.taxInvoiceWording
          : `${item.taxInvoiceWording} (${formatMinutesLabel(item.includedMinutes)} Minimum)`,
        amountExGstCents: item.standardRateExGstCents,
        gstApplicable: item.gstApplicable,
      }),
    );
  }

  const extraMinutes = Math.max(0, billedMinutes - included);
  if (extraMinutes > 0) {
    const extraIncrements = extraMinutes / increment;
    const inclusive=primary.additionalRateIncGstCents;
    const extraLine = line({
      kind: "additional_time",
      tradeCategory: trade,
      label: `Additional On-Site Time (${extraMinutes} mins @ $${centsToDollarString(inclusive??additionalRate)} / ${increment} min${inclusive!==undefined?" incl. GST":""})`,
      amountExGstCents: extraIncrements * additionalRate,
      gstApplicable: primary.gstApplicable,
    });
    lines.push(inclusive===undefined?extraLine:{...extraLine,...splitInclusiveGst(extraIncrements*inclusive,primary.gstApplicable)});
  }

  if (items.length > 1) {
    const shown = items.reduce((sum, item) => sum + (item.standardRateExGstCents ?? 0), 0);
    const discount = shown - (primary.standardRateExGstCents ?? 0);
    if (discount > 0) {
      lines.push(
        line({
          kind: "same_visit_discount",
          tradeCategory: trade,
          label: `Same-Visit Combined Work Discount (Total time on site: ${formatHoursLabel(billedMinutes)} — duplicate minimum waived)`,
          amountExGstCents: -discount,
          gstApplicable: primary.gstApplicable,
        }),
      );
    }
  }

  return { lines, billedMinutes };
}

export function priceMaterials(materialsCostExGstCents: number): InvoiceLine {
  assertCents(materialsCostExGstCents, "materials cost");
  if (materialsCostExGstCents < 0) throw new Error("Materials cost cannot be negative.");

  if (materialsCostExGstCents <= CONSUMABLES_INCLUDED_LIMIT_CENTS) {
    return line({
      kind: "consumables",
      label: "Consumables (included)",
      amountExGstCents: 0,
      gstApplicable: true,
    });
  }

  const allowance = applyPercentCents(materialsCostExGstCents, MATERIALS_ALLOWANCE_PERCENT);
  return line({
    kind: "materials",
    label: "Materials (including 30% sourcing, fuel and travel allowance)",
    amountExGstCents: materialsCostExGstCents + allowance,
    gstApplicable: true,
  });
}

export function quoteIndicativeRange(item: ServiceCatalogueItem): IndicativeRangeQuote {
  if (
    item.billingUnit !== "indicative_range" ||
    item.indicativeRangeMinExGstCents === null ||
    item.indicativeRangeMaxExGstCents === null
  ) {
    throw new Error(`Service ${item.serviceId} is not an indicative range.`);
  }
  const minGstCents = gstOnCents(item.indicativeRangeMinExGstCents, item.gstApplicable);
  const maxGstCents = gstOnCents(item.indicativeRangeMaxExGstCents, item.gstApplicable);
  return {
    serviceId: item.serviceId,
    minExGstCents: item.indicativeRangeMinExGstCents,
    maxExGstCents: item.indicativeRangeMaxExGstCents,
    minGstCents,
    maxGstCents,
    minIncGstCents: item.indicativeRangeMinExGstCents + minGstCents,
    maxIncGstCents: item.indicativeRangeMaxExGstCents + maxGstCents,
  };
}

/**
 * Deterministic visit pricing.
 * Compatible legacy timed groups retain task minimums and the duplicate-minimum
 * credit. Versioned handyman tariffs use one standalone minimum or one actual
 * time line when combined with a plumbing attendance. Independent dispatches
 * must be entered as separate attendances. Handyman time is never mixed into plumbing increments.
 */
export function priceVisit(input: PriceVisitInput): PriceVisitResult {
  const catalogue = input.catalogue ?? defaultServiceCatalogue;
  if (input.tasks.length === 0) throw new Error("A visit needs at least one service.");

  const resolved = input.tasks.map((task) => requireService(task.serviceId, catalogue));
  const plumbing = resolved.filter((item) => item.tradeCategory === "plumbing" && item.sameVisitEligible);
  const handyman = resolved.filter((item) => item.tradeCategory === "handyman" && item.sameVisitEligible);
  const ranges = resolved.filter((item) => item.billingUnit === "indicative_range");
  const unsupported = resolved.filter(
    (item) =>
      item.billingUnit !== "indicative_range" &&
      !(item.sameVisitEligible && (item.tradeCategory === "plumbing" || item.tradeCategory === "handyman")),
  );
  if (unsupported.length > 0) {
    throw new Error(`Unsupported billing for ${unsupported.map((item) => item.serviceId).join(", ")}`);
  }

  const mixedTimed = plumbing.length > 0 && handyman.length > 0;
  const lines: InvoiceLine[] = [];
  let billedPlumbingMinutes = 0;
  let billedHandymanMinutes = 0;

  if (plumbing.length > 0) {
    const priced = priceTimedGroup(plumbing, timedMinutes(input, "plumbing", mixedTimed), "plumbing");
    lines.push(...priced.lines);
    billedPlumbingMinutes = priced.billedMinutes;
  }
  if (handyman.length > 0) {
    const priced = priceTimedGroup(handyman, timedMinutes(input, "handyman", mixedTimed), "handyman", mixedTimed);
    lines.push(...priced.lines);
    billedHandymanMinutes = priced.billedMinutes;
  }

  const indicativeRanges = ranges.map((item) => {
    const quote = quoteIndicativeRange(item);
    lines.push(
      line({
        kind: "indicative_range",
        serviceId: item.serviceId,
        tradeCategory: item.tradeCategory,
        label: `${item.taxInvoiceWording} ($${centsToDollarString(quote.minIncGstCents)}–$${centsToDollarString(quote.maxIncGstCents)} inc GST)`,
        amountExGstCents: 0,
        gstApplicable: item.gstApplicable,
      }),
    );
    return quote;
  });

  if (input.materialsCostExGstCents !== undefined) {
    lines.push(priceMaterials(input.materialsCostExGstCents));
  }

  const totalOnSiteMinutes =
    input.totalOnSiteMinutes ??
    (input.plumbingOnSiteMinutes ?? 0) + (input.handymanOnSiteMinutes ?? 0);

  return {
    lines,
    ...totals(lines),
    totalOnSiteMinutes,
    billedPlumbingMinutes,
    billedHandymanMinutes,
    indicativeRanges,
  };
}

/** Net labour after the same-visit discount, used to check invoice reconciliation. */
export function reconciledLabourExGstCents(result: PriceVisitResult): number {
  return result.lines
    .filter((item) =>
      item.kind === "task_minimum" ||
      item.kind === "handyman_labour" ||
      item.kind === "additional_time" ||
      item.kind === "same_visit_discount",
    )
    .reduce((sum, item) => sum + item.amountExGstCents, 0);
}
