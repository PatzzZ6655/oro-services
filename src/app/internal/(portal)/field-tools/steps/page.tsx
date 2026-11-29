import Link from "next/link";
import { Suspense } from "react";
import { requireUser } from "@/lib/auth/current";
import { WaterStepsForm } from "@/components/field-tools/water-steps-form";
import { PortalFallback, PortalFrame } from "@/components/internal/portal-frame";

export const metadata = { title: "Water and gas steps", robots: { index: false, follow: false } };

export default function Page() {
  return (
    <Suspense fallback={<PortalFallback />}>
      <StepsPage />
    </Suspense>
  );
}

async function StepsPage() {
  const user = await requireUser();
  return (
    <PortalFrame email={user.email} name={user.name} showLogo={false}>
      <p className="text-sm">
        <Link href="/internal/field-tools" className="font-semibold text-brand-navy underline">
          Field tools
        </Link>
      </p>
      <h1 className="mt-3 text-2xl font-semibold text-brand-navy">Water and gas steps</h1>
      <p className="mt-1 text-sm text-slate-600">A checklist for one job. Tick the steps and keep the application numbers here.</p>
      <WaterStepsForm />
    </PortalFrame>
  );
}
