import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { requireUser } from "@/lib/auth/current";
import { PortalHome } from "@/components/internal/portal-home";
import { PortalFallback, PortalFrame } from "@/components/internal/portal-frame";
import { loadCachedPortalOverview } from "@/lib/internal/portal-overview-load";
import { safetyCards } from "@/lib/reports/safety";
import { formatAuDate } from "@/lib/reports/dates";
import { driveConfigured, listCachedRecentReports, type StoredReport } from "@/lib/reports/drive";

export const maxDuration = 60;

export default function Page() {
  return (
    <Suspense fallback={<PortalFallback />}>
      <Hub />
    </Suspense>
  );
}

async function Hub() {
  const user = await requireUser();

  return (
    <PortalFrame email={user.email} name={user.name} wide>
      <h1 className="text-2xl font-semibold text-brand-navy">Staff portal</h1>
      <Suspense fallback={<JobsOverviewPlaceholder />}>
        <JobsOverview />
      </Suspense>
      <ReportsPanel />
    </PortalFrame>
  );
}

function JobsOverviewPlaceholder() {
  return <p className="mt-4 text-sm text-slate-600">Loading jobs…</p>;
}

async function JobsOverview() {
  await connection();
  const overview = await loadCachedPortalOverview();
  return <PortalHome overview={overview} />;
}

async function recentReports(): Promise<{ status: "unconfigured" } | { status: "error" } | { status: "ready"; rows: StoredReport[] }> {
  if (!driveConfigured()) return { status: "unconfigured" };
  try {
    return { status: "ready", rows: await listCachedRecentReports() };
  } catch {
    return { status: "error" };
  }
}

function ReportsPanel() {
  return (
    <div className="mt-8 space-y-4">
      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-slate-500">Safety</h2>
        <ul className="grid gap-3 sm:grid-cols-2">
          {[...safetyCards, { kind: "training", title: "Training and licences", summary: "Licences and expiry dates." }].map((card) => (
            <li key={card.kind} className="rounded-2xl border border-slate-200 bg-white p-4">
              <h3 className="text-base font-semibold text-brand-navy">{card.title}</h3>
              <p className="mt-1 text-sm text-slate-600">{card.summary}</p>
              <Link
                href={card.kind === "training" ? "/internal/training" : `/internal/reports/${card.kind}`}
                className="mt-3 flex min-h-12 items-center justify-center rounded-xl bg-brand-navy px-4 text-sm font-semibold text-white"
              >
                {card.kind === "training" ? "Open" : "Start"}
              </Link>
            </li>
          ))}
        </ul>
      </section>
      <section className="rounded-2xl border border-slate-200 bg-white p-4">
        <h2 className="text-base font-semibold text-brand-navy">Recent reports</h2>
        <Suspense fallback={<RecentReportsPlaceholder />}>
          <RecentReports />
        </Suspense>
      </section>
    </div>
  );
}

function RecentReportsPlaceholder() {
  return <p className="mt-2 text-sm text-slate-600">Loading recent reports…</p>;
}

async function RecentReports() {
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
