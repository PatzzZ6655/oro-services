import type { Business } from "@/lib/jobs-app/types";

/** Future SaaS account key. Named org_id so it is not confused with a rental tenant. */
export const DEFAULT_ORG_ID = "oro";

export type TradeCategory = "plumbing" | "handyman" | "specialist_partner";
export type BillingUnit = "hour" | "fixed" | "indicative_range";
export type DocumentKind = "price_list" | "quotation" | "tax_invoice";

export type ServiceCatalogueItem = {
  serviceId: string;
  orgId: string;
  /** Legal / billing entity. Decoupled from tradeCategory. */
  business: Business;
  tradeCategory: TradeCategory;
  priceListWording: string;
  quotationWording: string;
  taxInvoiceWording: string;
  /** Minimum fee ex GST for hour/fixed items. Null for indicative ranges. */
  standardRateExGstCents: number | null;
  billingUnit: BillingUnit;
  indicativeRangeMinExGstCents: number | null;
  indicativeRangeMaxExGstCents: number | null;
  includedMinutes: number | null;
  incrementMinutes: number;
  /** Charge per increment after the included duration. */
  additionalRateExGstCents: number | null;
  /** Optional inclusive advertised rate; calculate GST from the exact inclusive amount. */
  additionalRateIncGstCents?: number;
  /** Actual rounded labour time for compatible tasks; the optional standalone tariff overrides only an independent attendance. */
  actualTimeOnly?: true;
  standaloneMinimum?: { includedMinutes: number; standardRateExGstCents: number };
  sameVisitEligible: boolean;
  gstApplicable: boolean;
  active: boolean;
  sortOrder: number;
};

export type CatalogueFilter = {
  orgId?: string;
  business?: Business;
  tradeCategory?: TradeCategory;
  includeInactive?: boolean;
};

export type VisitTaskInput = {
  serviceId: string;
};

export type PriceVisitInput = {
  tasks: readonly VisitTaskInput[];
  /** Used when the visit has only one timed trade group. */
  totalOnSiteMinutes?: number;
  plumbingOnSiteMinutes?: number;
  handymanOnSiteMinutes?: number;
  /** Combined materials / consumables cost ex GST for the attendance. */
  materialsCostExGstCents?: number;
  catalogue?: readonly ServiceCatalogueItem[];
};

export type InvoiceLineKind =
  | "task_minimum"
  | "additional_time"
  | "same_visit_discount"
  | "handyman_labour"
  | "consumables"
  | "materials"
  | "indicative_range";

export type InvoiceLine = {
  kind: InvoiceLineKind;
  serviceId?: string;
  tradeCategory?: TradeCategory;
  label: string;
  amountExGstCents: number;
  gstCents: number;
  amountIncGstCents: number;
  gstApplicable: boolean;
};

export type MoneyTotals = {
  subtotalExGstCents: number;
  gstCents: number;
  totalIncGstCents: number;
};

export type IndicativeRangeQuote = {
  serviceId: string;
  minExGstCents: number;
  maxExGstCents: number;
  minGstCents: number;
  maxGstCents: number;
  minIncGstCents: number;
  maxIncGstCents: number;
};

export type PriceVisitResult = MoneyTotals & {
  lines: InvoiceLine[];
  totalOnSiteMinutes: number;
  billedPlumbingMinutes: number;
  billedHandymanMinutes: number;
  indicativeRanges: IndicativeRangeQuote[];
};
