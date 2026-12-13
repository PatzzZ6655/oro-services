import Link from "next/link";
import { connection } from "next/server";
import { safetyLinks } from "@/lib/internal/field-safety";
import { formatAuDate } from "@/lib/reports/dates";
import { driveConfigured, listCachedRecentReports, type StoredReport } from "@/lib/reports/drive";

function Hint({ children }: { children: string }) {
  return <p className="mt-1 text-xs leading-snug text-neutral-500">{children}</p>;
}

export function SafetyGroup() {
  return (
    <section className="mt-8">
      <h2 className="text-sm font-semibold text-slate-500">Safety</h2>
      <ul className="mt-2 grid gap-3 sm:grid-cols-2">
        {safetyLinks.map((link) => (
          <li key={link.kind}>
            <Link href={link.href} className="flex min-h-11 items-center rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-brand-navy">
              {link.title}
            </Link>
            <Hint>{link.hint}</Hint>
          </li>
        ))}
      </ul>
    </section>
  );
}

async function recentReports(): Promise<{ status: "unconfigured" } | { status: "error" } | { status: "ready"; rows: StoredReport[] }> {
  if (!driveConfigured()) return { status: "unconfigured" };
  try {
    return { status: "ready", rows: await listCachedRecentReports() };
  } catch {
    return { status: "error" };
  }
}

export function RecentReportsPlaceholder() {
  return <p className="mt-2 text-sm text-slate-600">Loading recent reports…</p>;
}

export async function RecentReports() {
  await connection();
  const recent = await recentReports();
  return (
    <>
      {recent.status === "unconfigured" ? (
        <p className="mt-2 text-sm text-slate-600">Recent reports appear here once Google Drive is connected.</p>
      ) : null}
      {recent.status === "error" ? <p className="mt-2 text-sm text-slate-600">The report list could not be loaded.</p> : null}
      {recent.status === "ready" && recent.rows.length === 0 ? (
        <p className="mt-2 text-sm text-slate-600">No reports filed yet.</p>
      ) : null}
      {recent.status === "ready" && recent.rows.length > 0 ? (
        <ul className="mt-2 divide-y divide-slate-200">
          {recent.rows.map((row) => (
            <li key={row.id} className="flex items-center justify-between gap-3 py-3">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900">{row.title}</p>
                <p className="truncate text-sm text-slate-600">
                  {row.date ? formatAuDate(row.date) : "Date not recorded"}
                  {row.address ? ` · ${row.address}` : ""}
                </p>
              </div>
              <a href={row.url} target="_blank" rel="noopener noreferrer" className="shrink-0 text-sm font-semibold text-brand-navy underline">
                PDF
              </a>
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
