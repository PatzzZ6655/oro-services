import { listCatalogue } from "@/lib/platform/service-catalogue/catalogue";
import {
  CONSUMABLES_INCLUDED_LIMIT_CENTS,
  DEFAULT_INCREMENT_MINUTES,
  GST_PERCENT,
  MATERIALS_ALLOWANCE_PERCENT,
  centsToDollarString,
} from "@/lib/platform/service-catalogue/money";
import { defaultServiceCatalogue } from "@/lib/platform/service-catalogue/seed";
import type { ServiceCatalogueItem, TradeCategory } from "@/lib/platform/service-catalogue/types";
import type { Business } from "@/lib/jobs-app/types";

export type PriceListItemView = {
  wording: string;
};

export type PriceListTradeView = {
  tradeCategory: TradeCategory;
  heading: string;
  items: PriceListItemView[];
};

export type PriceListBusinessView = {
  business: Business;
  heading: string;
  trades: PriceListTradeView[];
};

export type PriceListRuleView = {
  heading: string;
  body: string;
};

export type PriceListView = {
  title: string;
  intro: string;
  businesses: PriceListBusinessView[];
  rulesHeading: string;
  rules: PriceListRuleView[];
  termsNote: string;
};

const BUSINESS_ORDER: readonly Business[] = ["emoro", "emporo"];

const BUSINESS_HEADING: Record<Business, string> = {
  emoro: "Emoro Building",
  emporo: "Emporo Plumbing",
};

const TRADE_ORDER: Record<Business, readonly TradeCategory[]> = {
  emoro: ["handyman"],
  emporo: ["plumbing", "specialist_partner"],
};

const TRADE_HEADING: Record<TradeCategory, string> = {
  handyman: "Handyman",
  plumbing: "Plumbing",
  specialist_partner: "Specialist Leak Detection",
};

function publicItems(
  catalogue: readonly ServiceCatalogueItem[],
  business: Business,
  tradeCategory: TradeCategory,
): PriceListItemView[] {
  return listCatalogue(catalogue, { business, tradeCategory }).map((item) => ({
    wording: item.priceListWording,
  }));
}

/** Customer-facing Price List data. Internal IDs, rates columns, and other document wording stay off this view. */
export function buildPriceListView(
  catalogue: readonly ServiceCatalogueItem[] = defaultServiceCatalogue,
): PriceListView {
  const businesses: PriceListBusinessView[] = [];

  for (const business of BUSINESS_ORDER) {
    const trades: PriceListTradeView[] = [];
    for (const tradeCategory of TRADE_ORDER[business]) {
      const items = publicItems(catalogue, business, tradeCategory);
      if (items.length === 0) continue;
      trades.push({
        tradeCategory,
        heading: TRADE_HEADING[tradeCategory],
        items,
      });
    }
    if (trades.length === 0) continue;
    businesses.push({
      business,
      heading: BUSINESS_HEADING[business],
      trades,
    });
  }

  const consumablesLimit = `$${centsToDollarString(CONSUMABLES_INCLUDED_LIMIT_CENTS)}`;

  return {
    title: "Price List",
    intro:
      "These are the current rates for Emoro Building handyman work and Emporo Plumbing. Scan this page from a tax invoice, or keep it for the job you have booked.",
    businesses,
    rulesHeading: "How we bill",
    rules: [
      {
        heading: "Same-visit work",
        body: `If more than one task is done on the same visit, we charge one minimum — the highest first-hour or 30-minute minimum for that trade — then extra on-site time in ${DEFAULT_INCREMENT_MINUTES}-minute blocks. Plumbing time and handyman time are counted separately.`,
      },
      {
        heading: "Handyman materials",
        body: `Handyman consumables of ${consumablesLimit} or less are included. Materials over ${consumablesLimit} are charged at cost plus ${MATERIALS_ALLOWANCE_PERCENT}% for sourcing, fuel and travel.`,
      },
      {
        heading: "GST",
        body: `Labour and materials on this page are shown excluding GST unless a line says including GST. GST is ${GST_PERCENT}% and is added on the tax invoice. Specialist leak detection is shown as an indicative range including GST.`,
      },
    ],
    termsNote: "These rates sit alongside our Terms and Conditions.",
  };
}

/** Flattened public copy, used to check the page never serialises catalogue internals. */
export function priceListPublicText(view: PriceListView = buildPriceListView()): string {
  const lines = [view.title, view.intro, view.rulesHeading, view.termsNote];
  for (const business of view.businesses) {
    lines.push(business.heading);
    for (const trade of business.trades) {
      lines.push(trade.heading);
      for (const item of trade.items) lines.push(item.wording);
    }
  }
  for (const rule of view.rules) {
    lines.push(rule.heading, rule.body);
  }
  return lines.join("\n");
}
