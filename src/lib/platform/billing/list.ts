import { neon } from "@neondatabase/serverless";
import { databaseConnectionString } from "@/lib/jobs/connection";
import type { Query } from "@/lib/jobs/queries";
import { platformDatabaseDecision } from "@/lib/platform/automations/types";
import { billingShadowEnabled } from "@/lib/platform/billing/gate";
import { winRate } from "@/lib/platform/billing/quote-flow";
import type { BillingDocRow } from "@/lib/platform/billing/types";

export function melbourneStamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const parts = new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Melbourne",
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  return `${pick("weekday")} ${pick("day")} ${pick("month")} ${pick("year")}, ${pick("hour")}:${pick("minute")} ${pick("dayPeriod").toLowerCase()}`;
}

type StoredDoc = {
  id: string;
  kind: "quote" | "invoice";
  business: "emoro" | "emporo";
  job_id: string;
  is_test: boolean;
  shadow: boolean;
  number: string | null;
  property_address: string | null;
  note: string | null;
  revision: number | string;
  status: string;
  accepted: boolean | string | null;
  sent: boolean | string | null;
  sections: unknown;
  created_at: string | Date;
};

function flag(value: unknown): boolean {
  return value === true || value === "t" || value === "true";
}

/** The status column only allows draft, superseded, issued, and void. Sent and accepted are events. */
export function filterBillingDocs<T extends { number: string; jobId: string; address?: string; sections?: unknown }>(docs: readonly T[], query: string): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...docs];
  return docs.filter((doc) => [doc.number, doc.jobId, doc.address ?? "", typeof doc.sections === "object" && doc.sections ? JSON.stringify(doc.sections) : ""].join("\n").toLowerCase().includes(needle));
}

export function shadowDisplay(row: { number: string; note: string; status: string; accepted: boolean; sent: boolean }): { number: string; status: string } {
  const note = row.note.trim();
  const number = row.number.trim() || (/^TEST_Q_S\d+$/.test(note) ? note : "");
  const status = row.accepted ? "accepted" : row.sent ? "sent" : row.status;
  return { number, status };
}

async function openRead(): Promise<Query | null> {
  const url = process.env.PLATFORM_DATABASE_URL?.trim() ?? "";
  if (platformDatabaseDecision(url) !== "check") return null;
  const sql = neon(databaseConnectionString(url));
  return async (text, params = []) => (await sql.query(text, params)) as never[];
}

/** Reads shadow rows. It does not write. */
export async function listBillingShadow(env: object = process.env): Promise<{ docs: BillingDocRow[]; flagOn: boolean; note: string; win: { quotes: number; accepted: number; rate: string } }> {
  const flagOn = billingShadowEnabled(env);
  try {
    const query = await openRead();
    const emptyWin = winRate({ quotes: 0, accepted: 0 });
    if (!query) return { docs: [], flagOn, note: "The test database is not connected.", win: emptyWin };
    const ready = await query<{ exists: boolean }>(`SELECT to_regclass('platform.billing_docs') IS NOT NULL AS exists`);
    if (!ready[0]?.exists) return { docs: [], flagOn, note: "", win: emptyWin };
    const counted = await query<{ quotes: number | string; accepted: number | string }>(
      `SELECT count(*)::int AS quotes, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM platform.billing_events e WHERE e.doc_id = d.id AND e.action = 'accepted'))::int AS accepted
       FROM platform.billing_docs d WHERE d.kind = 'quote'`,
    ).catch(() => [{ quotes: 0, accepted: 0 }]);
    const rows = await query<StoredDoc>(
      `SELECT d.id::text, d.kind, d.business, d.job_id, d.is_test, d.shadow, d.number, d.note, d.property_address, d.revision, d.status, d.sections, d.created_at,
        EXISTS (SELECT 1 FROM platform.billing_events e WHERE e.doc_id = d.id AND e.action = 'accepted') AS accepted,
        EXISTS (SELECT 1 FROM platform.billing_events e WHERE e.doc_id = d.id AND e.action = 'sent') AS sent
       FROM platform.billing_docs d
       ORDER BY d.created_at DESC
       LIMIT 100`,
    );
    return {
      flagOn,
      note: "",
      win: winRate({ quotes: Number(counted[0]?.quotes ?? 0), accepted: Number(counted[0]?.accepted ?? 0) }),
      docs: rows.flatMap((row) => {
        if (row.kind !== "quote" && row.kind !== "invoice") return [];
        if (row.business !== "emoro" && row.business !== "emporo") return [];
        const shown = shadowDisplay({
          number: row.number ?? "",
          note: row.note ?? "",
          status: row.status,
          accepted: flag(row.accepted),
          sent: flag(row.sent),
        });
        return [{
          id: row.id,
          kind: row.kind,
          business: row.business,
          jobId: row.job_id,
          isTest: row.is_test === true,
          shadow: row.shadow === true,
          number: shown.number,
          address: row.property_address ?? "",
          revision: Number(row.revision),
          status: shown.status,
          sections: row.sections,
          createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
        }];
      }),
    };
  } catch {
    return { docs: [], flagOn, note: "The test database is not connected.", win: winRate({ quotes: 0, accepted: 0 }) };
  }
}
