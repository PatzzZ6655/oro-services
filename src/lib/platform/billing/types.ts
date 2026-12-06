import type { QuoteSections } from "@/lib/jobs-app/draft-copy";
import type { AmountLayout, InvoiceTask, NotesMode, QaChoice } from "@/lib/jobs-app/invoice";

export type BillingKind = "quote" | "invoice";

export type BillingBusiness = "emoro" | "emporo";

/** Text and layout fields from an invoice create. Amounts are not part of this. */
export type InvoiceSections = {
  primaryObjective: string;
  tasks: InvoiceTask[];
  recommendation: string;
  notesMode: NotesMode;
  notesText: string;
  qaBox: QaChoice;
  amountLayout: AmountLayout;
  labourLabel?: string;
  keepCallout?: boolean;
  variationDesc?: string;
  scopeArea?: string;
  depositObjective?: string;
  conditions?: string[];
};

/** Quote wording plus the pricing choice. Both pricing paragraphs stay in the template. */
export type QuoteShadowSections = QuoteSections & {
  pricingType: "one" | "two";
  keepBothPricingParagraphs: true;
};

export type BillingDocRow = {
  id: string;
  kind: BillingKind;
  business: BillingBusiness;
  jobId: string;
  isTest: boolean;
  shadow: boolean;
  number: string;
  address: string;
  revision: number;
  status: string;
  sections: unknown;
  createdAt: string;
};

export type BillingLine = {
  id: string;
  docId: string;
  position: number;
  kind: string;
  label: string;
  description: string;
  qty: string;
  unitEx: string;
  amountEx: string;
  gst: string;
  amountInc: string;
};

export type BillingJob = {
  title?: string;
  address?: string;
  phone?: string | readonly string[] | null;
  isTest?: boolean;
};
