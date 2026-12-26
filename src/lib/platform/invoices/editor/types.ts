import type { Business } from "@/lib/jobs-app/types";
import type { InvoiceKind } from "@/lib/platform/invoices/tokens";
import type { InvoiceLine, PriceVisitResult } from "@/lib/platform/service-catalogue/types";
import type { InvoiceLifecycleState } from "@/lib/platform/invoices/lifecycle";
import type { EmailOutboxRow } from "@/lib/platform/outbox/types";
import type { InvoiceEditorEntity } from "@/lib/platform/invoices/editor/entities";

export const invoiceEditorKinds = ["general", "final", "deposit", "stage1", "stage2"] as const;

export type InvoiceEditorDraft = {
  billingEntity: Business;
  kind: InvoiceKind;
  customerName: string;
  address: string;
  recipientEmail: string;
  invoiceNumber: string;
  issueDate: string;
  serviceIds: string[];
  totalOnSiteMinutes: number;
  plumbingOnSiteMinutes: number;
  handymanOnSiteMinutes: number;
  /** Internal materials / consumables cost, dollars as typed. Empty means no materials line. */
  materialsCost: string;
  workCompleted: string;
  recommendation: string;
};

export type InvoiceEditorLockedFields = {
  billingEntity: Business;
  legalName: string;
  abn: string;
  bank: InvoiceEditorEntity["bank"];
  invoiceNumber: string;
  recipientEmail: string;
  lines: InvoiceLine[];
  subtotalExGstCents: number;
  gstCents: number;
  totalIncGstCents: number;
};

export type InvoiceEditorQrIndicator = {
  kind: InvoiceKind;
  termsQr: true;
  priceListEligible: boolean;
  priceListQrReady: boolean;
  label: string;
};

export type InvoiceEditorPreview = {
  draftOnly: true;
  liveSend: false;
  writesDatabase: false;
  entity: InvoiceEditorEntity;
  kind: InvoiceKind;
  kindLabel: string;
  invoiceNumber: string;
  issueDate: string;
  dueDate: string;
  customerName: string;
  address: string;
  recipientEmail: string;
  workCompleted: string;
  recommendation: string;
  pricing: PriceVisitResult | null;
  pricingError: string;
  materialsCustomerLabel: string;
  qr: InvoiceEditorQrIndicator;
  locked: InvoiceEditorLockedFields;
};

export type InvoiceEditorCatalogueOption = {
  serviceId: string;
  tradeCategory: "plumbing" | "handyman" | "specialist_partner";
  invoiceWording: string;
  priceListHint: string;
};

export type InvoiceEditorCatalogueGroup = {
  tradeCategory: "plumbing" | "handyman" | "specialist_partner";
  heading: string;
  hint: string;
  items: InvoiceEditorCatalogueOption[];
};

export type InvoiceEditorStagingState = {
  lifecycle: InvoiceLifecycleState;
  outbox: EmailOutboxRow | null;
};

export type InvoiceEditorAction =
  | "preview"
  | "stageSend"
  | "undoSend"
  | "markPaidPreview";
