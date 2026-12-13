import Link from "next/link";
import { Suspense } from "react";
import { requireUser } from "@/lib/auth/current";
import { AddressLookup } from "@/components/field-tools/address-lookup";
import { AlwaysOn } from "@/components/field-tools/always-on";
import { Calculators } from "@/components/field-tools/calculators";
import { RecentReports, RecentReportsPlaceholder, SafetyGroup } from "@/components/internal/field-safety";
import { PortalFallback, PortalFrame } from "@/components/internal/portal-frame";
import { metroCouncilChoices } from "@/lib/field-tools/pack";
import { reportCards } from "@/lib/reports/catalog";

export const metadata = { title: "Field tools", robots: { index: false, follow: false } };

export default function Page() {
  return (
    <Suspense fallback={<PortalFallback />}>
      <FieldToolsPage />
    </Suspense>
  );
}

async function FieldToolsPage() {
  const user = await requireUser();
  return (
    <PortalFrame email={user.email} name={user.name} showLogo={false}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-2xl font-semibold text-brand-navy">Field tools</h1>
        <span className="flex flex-wrap gap-4">
          <Link href="/internal/field-tools/steps" className="text-sm font-semibold text-brand-navy underline">
            Water and gas steps
          </Link>
          <Link href="/internal/field-tools/reference" className="text-sm font-semibold text-brand-navy underline">
            Code reference
          </Link>
        </span>
      </div>
      <p className="mt-1 text-sm text-slate-600">Address lookup and site calculators for the 31 metropolitan councils.</p>
      <section className="mt-4">
        <h2 className="text-sm font-semibold text-slate-500">Inspections and job records</h2>
        <ul className="mt-2 grid gap-2 sm:grid-cols-2">
          {reportCards.map((card) => (
            <li key={card.kind}>
              <Link href={`/internal/reports/${card.kind}`} className="flex min-h-11 items-center rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-brand-navy">
                {card.title}
              </Link>
            </li>
          ))}
        </ul>
      </section>
      <SafetyGroup />
      <section className="mt-8 rounded-2xl border border-slate-200 bg-white p-4">
        <h2 className="text-base font-semibold text-brand-navy">Recent reports</h2>
        <Suspense fallback={<RecentReportsPlaceholder />}>
          <RecentReports />
        </Suspense>
      </section>
      <AddressLookup councils={metroCouncilChoices()} />
      <AlwaysOn />
      <Calculators />
    </PortalFrame>
  );
}
