import { isBusiness, type Business } from "@/lib/jobs-app/types";
import { invoiceTypeLabel, isInvoiceType } from "@/lib/jobs-app/invoice";
import { dollarsToCents } from "@/lib/platform/service-catalogue/money";
import { getService } from "@/lib/platform/service-catalogue/catalogue";
import { defaultServiceCatalogue } from "@/lib/platform/service-catalogue/seed";
import type { InvoiceKind } from "@/lib/platform/invoices/tokens";
import { printedInvoiceNumber } from "@/lib/platform/invoices/tokens";
import { draftInvoiceNumber } from "@/lib/platform/invoices/editor/entities";
import { invoiceEditorServiceIds } from "@/lib/platform/invoices/editor/catalogue";
import type { InvoiceEditorDraft } from "@/lib/platform/invoices/editor/types";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function emptyInvoiceEditorDraft(now = new Date()): InvoiceEditorDraft {
  const issueDate = melbourneDate(now);
  return {
    billingEntity: "emoro",
    kind: "general",
    customerName: "",
    address: "",
    recipientEmail: "",
    invoiceNumber: printedInvoiceNumber(draftInvoiceNumber("emoro"), "general"),
    issueDate,
    serviceIds: [],
    totalOnSiteMinutes: 60,
    plumbingOnSiteMinutes: 60,
    handymanOnSiteMinutes: 60,
    materialsCost: "",
    workCompleted: "",
    recommendation: "",
  };
}

export function melbourneDate(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Australia/Melbourne",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function invoiceEditorKindLabel(kind: InvoiceKind): string {
  return invoiceTypeLabel(kind);
}

function text(value: unknown, max = 4000): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function minutes(value: unknown, fallback: number): number {
  const raw = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(raw) || raw < 0) return fallback;
  return Math.round(raw);
}

function serviceIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const allowed = invoiceEditorServiceIds();
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (!allowed.has(id) || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

/** Invoice number is derived from billing entity and kind. Client or AI values are ignored. */
export function lockedDraftInvoiceNumber(business: Business, kind: InvoiceKind): string {
  return printedInvoiceNumber(draftInvoiceNumber(business), kind);
}

export function parseInvoiceEditorDraft(input: unknown, now = new Date()): InvoiceEditorDraft {
  const row = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const billingEntity: Business = isBusiness(row.billingEntity) ? row.billingEntity : "emoro";
  const kind: InvoiceKind = isInvoiceType(row.kind) ? row.kind : "general";
  const issueDate = DATE.test(text(row.issueDate, 10)) ? text(row.issueDate, 10) : melbourneDate(now);
  return {
    billingEntity,
    kind,
    customerName: text(row.customerName, 200),
    address: text(row.address, 300),
    recipientEmail: text(row.recipientEmail, 200).toLowerCase(),
    invoiceNumber: lockedDraftInvoiceNumber(billingEntity, kind),
    issueDate,
    serviceIds: serviceIds(row.serviceIds),
    totalOnSiteMinutes: minutes(row.totalOnSiteMinutes, 60),
    plumbingOnSiteMinutes: minutes(row.plumbingOnSiteMinutes, minutes(row.totalOnSiteMinutes, 60)),
    handymanOnSiteMinutes: minutes(row.handymanOnSiteMinutes, minutes(row.totalOnSiteMinutes, 60)),
    materialsCost: text(row.materialsCost, 20),
    workCompleted: text(row.workCompleted, 8000),
    recommendation: text(row.recommendation, 4000),
  };
}

export function selectedTrades(draft: InvoiceEditorDraft): {
  plumbing: boolean;
  handyman: boolean;
  specialist: boolean;
} {
  let plumbing = false;
  let handyman = false;
  let specialist = false;
  for (const id of draft.serviceIds) {
    const item = getService(id, defaultServiceCatalogue);
    if (!item) continue;
    if (item.tradeCategory === "plumbing") plumbing = true;
    if (item.tradeCategory === "handyman") handyman = true;
    if (item.tradeCategory === "specialist_partner") specialist = true;
  }
  return { plumbing, handyman, specialist };
}

export function materialsCostExGstCents(draft: InvoiceEditorDraft): number | undefined {
  const raw = draft.materialsCost.trim();
  if (!raw) return undefined;
  return dollarsToCents(raw);
}

export const DURATION_INCREMENTS = Array.from({ length: 32 }, (_, index) => (index + 1) * 15);
