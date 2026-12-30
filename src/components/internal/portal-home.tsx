import Link from "next/link";
import { deskMainTone } from "@/lib/jobs-app/desk-list";
import { neonOnlyOn } from "@/lib/platform/cutover/flags";
import { mainStatusLabels } from "@/lib/job-status/map";
import { portalActions, portalGroupsFor } from "@/lib/internal/portal-links";
import { portalCountEntries, type PortalOverview } from "@/lib/internal/portal-overview";

function Hint({ children }: { children: string }) {
  return <p className="mt-1 text-xs leading-snug text-neutral-500">{children}</p>;
}

export function PortalHome({ overview }: { overview: PortalOverview }) {
  const entries = portalCountEntries(overview.counts);
  const visitLabel = overview.visits.count === 1 ? "visit" : "visits";
  return (
    <div className="mt-2 space-y-8">
      <section className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
        <h2 className="text-sm font-semibold text-slate-500">Overview</h2>
        {overview.ok ? (
          <>
            <ul className="mt-3 flex flex-wrap gap-2" aria-label="Jobs by status">
              {entries.map((entry) => (
                <li key={entry.id}>
                  <span className={`inline-flex min-h-9 items-center gap-2 rounded-full px-3 text-sm font-semibold ${deskMainTone[entry.id]}`}>
                    {mainStatusLabels[entry.id]}
                    <span className="tabular-nums">{entry.count}</span>
                  </span>
                </li>
              ))}
            </ul>
            <div className="mt-5 border-t border-slate-200 pt-4">
              <p className="text-sm font-semibold text-slate-500">Today</p>
              <p className="mt-1 text-3xl font-semibold tabular-nums text-brand-navy">{overview.visits.count}</p>
              <p className="text-sm text-slate-600">{visitLabel}</p>
              {overview.visits.next ? (
                <p className="mt-2 text-base text-slate-900">
                  Next · {overview.visits.next.when ? `${overview.visits.next.when} · ` : ""}{overview.visits.next.address}
                </p>
              ) : (
                <p className="mt-2 text-base text-slate-600">No visit booked today.</p>
              )}
            </div>
          </>
        ) : (
          <p className="mt-3 text-sm text-slate-600">The job list could not be loaded. Nothing was changed.</p>
        )}
        <div className="mt-5 grid gap-3 sm:grid-cols-2">
          {portalActions.map((action) => (
            <div key={action.href + action.label}>
              <Link href={action.href} className="flex min-h-12 items-center justify-center rounded-xl bg-brand-navy px-4 text-base font-semibold text-white">
                {action.label}
              </Link>
              <Hint>{action.hint}</Hint>
            </div>
          ))}
        </div>
      </section>
      {portalGroupsFor(neonOnlyOn()).map((group) => (
        <section key={group.title}>
          <h2 className="text-sm font-semibold text-slate-500">{group.title}</h2>
          <ul className="mt-2 grid gap-3 sm:grid-cols-2">
            {group.links.map((link) => (
              <li key={link.href}>
                <Link href={link.href} className="flex min-h-11 items-center rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-brand-navy">
                  {link.label}
                </Link>
                <Hint>{link.hint}</Hint>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
