import { compareTaxInvoice, type InvoiceCompare } from "@/lib/platform/invoices/compare";
import type { InvoiceKind, InvoiceSource } from "@/lib/platform/invoices/tokens";
import type { RealDoc } from "@/lib/platform/invoices/compare";

/** The stored number may already include _D, _S1, _S2, or _F. The generator wants the base. */
export function invoiceKindFrom(type: string, number: string): { kind: InvoiceKind; base: string } {
  const trimmed = number.trim();
  const suffix = /_(D|S1|S2|F)(?:_F)?$/.exec(trimmed);
  const base = suffix ? trimmed.slice(0, trimmed.length - suffix[0].length) : trimmed;
  if (suffix?.[1] === "D") return { kind: "deposit", base };
  if (suffix?.[1] === "S1") return { kind: "stage1", base };
  if (suffix?.[1] === "S2") return { kind: "stage2", base };
  if (suffix?.[1] === "F") return { kind: "final", base };
  const text = type.toLowerCase();
  if (text.includes("deposit")) return { kind: "deposit", base };
  if (text.includes("stage 1") || text.includes("stage1")) return { kind: "stage1", base };
  if (text.includes("stage 2") || text.includes("stage2")) return { kind: "stage2", base };
  if (text.includes("final")) return { kind: "final", base };
  return { kind: "general", base };
}

/** Invoices issued before 29 Nov 2026 were due 45 days later. Newer ones are due in 30 days. */
export function duePolicy(issueDate: string): "current" | "historical" {
  return issueDate.trim() < "2026-11-29" ? "historical" : "current";
}

export type RecentInvoice = { source: InvoiceSource; doc: RealDoc; due?: "current" | "historical" };

/** Read-only compare. Only the latest 20 rows are used. */
export function compareRecentInvoices(rows: readonly RecentInvoice[]): { compared: number; matches: number; mismatches: number; missing: number; exceptions: number; rows: InvoiceCompare[] } {
  const latest = rows.slice(-20);
  const compared = latest.map((row) => compareTaxInvoice(row.source, row.doc, row.due ? { due: row.due } : undefined));
  return {
    compared: compared.length,
    matches: compared.filter((row) => row.status === "match").length,
    mismatches: compared.filter((row) => row.status === "mismatch").length,
    missing: compared.filter((row) => row.status === "missing").length,
    exceptions: compared.filter((row) => row.status === "exception").length,
    rows: compared,
  };
}

export type CompareView = { headline: string; lines: string[] };

export const compareUnread: CompareView = {
  headline: "最近 20 张发票没有读到。",
  lines: ["Notion or Google Docs was not read. Nothing was copied."],
};

/** The count Pat sees. Mismatch lines stay in the details. */
export function compareView(report: { compared: number; matches: number; rows: readonly InvoiceCompare[] }): CompareView {
  const lines = report.rows
    .filter((row) => row.status === "mismatch" || row.status === "missing")
    .map((row) => `${row.id} · ${row.mismatches.join(", ") || row.status}`);
  return { headline: `${report.compared} 张里 ${report.matches} 张一致`, lines };
}
