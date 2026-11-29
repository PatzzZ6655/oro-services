import { unmappedFields, type UnmappedField } from "@/lib/platform/catalog";
import { sameDay, sameMoney, sameText } from "@/lib/platform/fields";
import type { MappedWarranty } from "@/lib/platform/map";

export type KeyRow = { id: string; fields: Record<string, string> };

export type EntitySnapshot = { notion: number; copied: number; neon: number; rows: KeyRow[] };

export type BusinessSnapshot = {
  business: string;
  properties: EntitySnapshot;
  contacts: EntitySnapshot;
  jobs: EntitySnapshot;
  quotes: EntitySnapshot;
  invoices: EntitySnapshot;
  warranties: EntitySnapshot;
  documents: EntitySnapshot;
  skippedPlaceholders: number;
  warrantiesDetail: MappedWarranty[];
  unreadable: string[];
};

export type UnreadableSource = { business: string; source: string; note: "source not readable" };

export type FieldMismatch = { business: string; entity: string; id: string; field: string; notion: string; neon: string };

export type SyncDrift = { business: string; id: string; field: string; computed: string; notionSync: string };

export type ReconcileReport = {
  mismatches: FieldMismatch[];
  mismatchCount: number;
  syncDrift: SyncDrift[];
  unmapped: UnmappedField[];
  unreadable: UnreadableSource[];
  counts: { business: string; entity: string; notion: number; copied: number; neon: number }[];
};

const shown = 40;

function index(rows: KeyRow[]): Map<string, KeyRow> {
  return new Map(rows.map((row) => [row.id, row]));
}

function compare(business: string, entity: string, notionRows: KeyRow[], neonRows: KeyRow[], money: Set<string>, days: Set<string>): FieldMismatch[] {
  const found = index(neonRows);
  const mismatches: FieldMismatch[] = [];
  for (const row of notionRows) {
    const other = found.get(row.id);
    if (!other) {
      mismatches.push({ business, entity, id: row.id, field: "(row)", notion: "present", neon: "missing" });
      continue;
    }
    for (const [field, value] of Object.entries(row.fields)) {
      const neon = other.fields[field] ?? "";
      const equal = money.has(field) ? sameMoney(value, neon) : days.has(field) ? sameDay(value, neon) : sameText(value, neon);
      if (!equal) mismatches.push({ business, entity, id: row.id, field, notion: value, neon });
    }
  }
  for (const row of neonRows) {
    if (!notionRows.some((item) => item.id === row.id)) {
      mismatches.push({ business, entity, id: row.id, field: "(row)", notion: "missing", neon: "present" });
    }
  }
  return mismatches;
}

export function reconcile(snapshots: BusinessSnapshot[], neon: Record<string, BusinessSnapshot>): ReconcileReport {
  const mismatches: FieldMismatch[] = [];
  const syncDrift: SyncDrift[] = [];
  const unreadable: UnreadableSource[] = [];
  const counts: ReconcileReport["counts"] = [];
  const days = new Set(["issueDate", "paidDate", "startDate"]);
  const money = new Set(["amount", "quotedAmount"]);
  for (const snapshot of snapshots) {
    const stored = neon[snapshot.business];
    const pairs: [string, EntitySnapshot, EntitySnapshot | undefined][] = [
      ["properties", snapshot.properties, stored?.properties],
      ["contacts", snapshot.contacts, stored?.contacts],
      ["jobs", snapshot.jobs, stored?.jobs],
      ["quotes", snapshot.quotes, stored?.quotes],
      ["invoices", snapshot.invoices, stored?.invoices],
      ["warranties", snapshot.warranties, stored?.warranties],
      ["documents", snapshot.documents, stored?.documents],
    ];
    for (const [entity, source, target] of pairs) {
      const neonRows = target?.rows ?? [];
      counts.push({ business: snapshot.business, entity, notion: source.notion, copied: source.copied, neon: target?.neon ?? neonRows.length });
      mismatches.push(...compare(snapshot.business, entity, source.rows, neonRows, money, days));
    }
    for (const source of snapshot.unreadable) unreadable.push({ business: snapshot.business, source, note: "source not readable" });
    for (const warranty of snapshot.warrantiesDetail) {
      if (!warranty.computed) continue;
      const pairs: [string, string, string][] = [
        ["reminder", warranty.computed.reminder, warranty.sync.reminder],
        ["due", warranty.computed.due, warranty.sync.due],
        ["end", warranty.computed.end, warranty.sync.end],
      ];
      for (const [field, computed, notionSync] of pairs) {
        if (notionSync && !sameDay(computed, notionSync)) {
          syncDrift.push({ business: snapshot.business, id: warranty.notionId, field, computed, notionSync });
        }
      }
    }
  }
  return {
    mismatches: mismatches.slice(0, shown),
    mismatchCount: mismatches.length,
    syncDrift: syncDrift.slice(0, shown),
    unmapped: unmappedFields,
    unreadable,
    counts,
  };
}

export function reportText(report: ReconcileReport): string {
  const lines = ["Platform copy reconcile"];
  for (const count of report.counts) {
    lines.push(`${count.business} ${count.entity}: notion ${count.notion}, copied ${count.copied}, neon ${count.neon}`);
  }
  lines.push(`Stored mismatches: ${report.mismatchCount}`);
  for (const mismatch of report.mismatches) {
    lines.push(`- ${mismatch.business} ${mismatch.entity} ${mismatch.id} ${mismatch.field}: notion ${JSON.stringify(mismatch.notion)} neon ${JSON.stringify(mismatch.neon)}`);
  }
  lines.push(`Aftercare sync drift (computed, not stored): ${report.syncDrift.length}${report.syncDrift.length === shown ? "+" : ""}`);
  for (const drift of report.syncDrift) {
    lines.push(`- ${drift.business} ${drift.id} ${drift.field}: computed ${drift.computed}, notion sync ${drift.notionSync}`);
  }
  lines.push(`Sources not readable: ${report.unreadable.length}`);
  for (const source of report.unreadable) lines.push(`- ${source.business} ${source.source}: ${source.note}`);
  lines.push(`Unmapped fields: ${report.unmapped.length}`);
  for (const field of report.unmapped) lines.push(`- ${field.database}.${field.field}: ${field.reason}`);
  return lines.join("\n");
}
