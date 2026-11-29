import Link from "next/link";
import { Suspense } from "react";
import { requireUser } from "@/lib/auth/current";
import { AddressLookup } from "@/components/field-tools/address-lookup";
import { AlwaysOn } from "@/components/field-tools/always-on";
import { Calculators } from "@/components/field-tools/calculators";
import { PortalFallback, PortalFrame } from "@/components/internal/portal-frame";
import { metroCouncilChoices } from "@/lib/field-tools/pack";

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
      <AddressLookup councils={metroCouncilChoices()} />
      <AlwaysOn />
      <Calculators />
    </PortalFrame>
  );
}
