import { invoiceEditorEntity } from "@/lib/platform/invoices/editor/entities";
import { isBusiness, type Business } from "@/lib/jobs-app/types";
import { canonicalJson, sha256Hex } from "@/lib/platform/quotes/online/hash";
import { gstOnCents } from "@/lib/platform/service-catalogue/money";
import type { QuoteLineItem, QuoteSnapshot } from "@/lib/platform/quotes/online/types";

export const DEFAULT_QUOTE_TERMS_SUMMARY =
  "This quotation is valid until the expiry date shown. It covers only the work and materials listed. Extra work needs approval before it starts. Full terms: https://www.orosvc.com/terms";

function asCents(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value === "string" && /^-?\d+$/.test(value.trim())) return Number(value.trim());
  return null;
}

function asText(value: unknown, max = 400): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

export function snapshotHashOf(snapshot: Omit<QuoteSnapshot, "snapshotHash"> | QuoteSnapshot): string {
  const { snapshotHash: _ignored, ...rest } = snapshot as QuoteSnapshot;
  return sha256Hex(canonicalJson(rest));
}

export function normalizeQuoteLineItems(value: unknown): QuoteLineItem[] {
  if (!Array.isArray(value)) return [];
  const lines: QuoteLineItem[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const label = asText(row.label, 240);
    const amountExGstCents = asCents(row.amountExGstCents);
    if (!label || amountExGstCents == null) continue;
    const gstCents = asCents(row.gstCents) ?? gstOnCents(amountExGstCents, row.gstApplicable !== false);
    const amountIncGstCents = asCents(row.amountIncGstCents) ?? amountExGstCents + gstCents;
    lines.push({ label, amountExGstCents, gstCents, amountIncGstCents });
  }
  return lines;
}

export function buildQuoteSnapshot(input: {
  business: Business;
  quoteNumber?: string;
  customerName?: string;
  address?: string;
  recipientName?: string;
  recipientEmail?: string;
  scopeItems?: readonly string[];
  lineItems?: readonly QuoteLineItem[];
  termsSummary?: string;
  expiresAt: string;
}): QuoteSnapshot {
  const entity = invoiceEditorEntity(input.business);
  const lineItems = [...(input.lineItems ?? [])];
  const subtotalExGstCents = lineItems.reduce((sum, line) => sum + line.amountExGstCents, 0);
  const gstCents = lineItems.reduce((sum, line) => sum + line.gstCents, 0);
  const draft: Omit<QuoteSnapshot, "snapshotHash"> = {
    quoteNumber: (input.quoteNumber ?? "").trim(),
    billingEntity: input.business,
    legalName: entity.legalName,
    tradingName: entity.tradingName,
    abn: entity.abn,
    email: entity.email,
    customerName: (input.customerName ?? "").trim(),
    address: (input.address ?? "").trim(),
    recipientName: (input.recipientName ?? "").trim(),
    recipientEmail: (input.recipientEmail ?? "").trim().toLowerCase(),
    scopeItems: (input.scopeItems ?? []).map((item) => item.trim()).filter(Boolean),
    lineItems,
    subtotalExGstCents,
    gstCents,
    totalIncGstCents: subtotalExGstCents + gstCents,
    termsSummary: (input.termsSummary ?? DEFAULT_QUOTE_TERMS_SUMMARY).trim() || DEFAULT_QUOTE_TERMS_SUMMARY,
    expiresAt: input.expiresAt,
  };
  return { ...draft, snapshotHash: snapshotHashOf(draft) };
}

export function parseQuoteSnapshot(value: unknown): QuoteSnapshot | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  if (!isBusiness(row.billingEntity) && !isBusiness(row.business)) return null;
  const business = isBusiness(row.billingEntity) ? row.billingEntity : (row.business as Business);
  const expiresAt = asText(row.expiresAt, 40);
  if (!expiresAt) return null;
  return buildQuoteSnapshot({
    business,
    quoteNumber: asText(row.quoteNumber, 80),
    customerName: asText(row.customerName, 160),
    address: asText(row.address, 240),
    recipientName: asText(row.recipientName, 160),
    recipientEmail: asText(row.recipientEmail, 160),
    scopeItems: Array.isArray(row.scopeItems) ? row.scopeItems.filter((item): item is string => typeof item === "string") : [],
    lineItems: normalizeQuoteLineItems(row.lineItems),
    termsSummary: asText(row.termsSummary, 800),
    expiresAt,
  });
}

export function publicQuoteSnapshot(snapshot: QuoteSnapshot): QuoteSnapshot {
  return {
    quoteNumber: snapshot.quoteNumber,
    billingEntity: snapshot.billingEntity,
    legalName: snapshot.legalName,
    tradingName: snapshot.tradingName,
    abn: snapshot.abn,
    email: snapshot.email,
    customerName: snapshot.customerName,
    address: snapshot.address,
    recipientName: snapshot.recipientName,
    recipientEmail: snapshot.recipientEmail,
    scopeItems: snapshot.scopeItems,
    lineItems: snapshot.lineItems.map((line) => ({
      label: line.label,
      amountExGstCents: line.amountExGstCents,
      gstCents: line.gstCents,
      amountIncGstCents: line.amountIncGstCents,
    })),
    subtotalExGstCents: snapshot.subtotalExGstCents,
    gstCents: snapshot.gstCents,
    totalIncGstCents: snapshot.totalIncGstCents,
    termsSummary: snapshot.termsSummary,
    expiresAt: snapshot.expiresAt,
    snapshotHash: snapshot.snapshotHash,
  };
}
