import { Suspense } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { SiteFrame } from "@/components/site-frame";
import { PriceListView } from "@/components/price-list-view";
import { buildPriceListView } from "@/lib/platform/service-catalogue/price-list";
import { priceListTokenAccepted } from "@/lib/platform/service-catalogue/price-list-token";

export const metadata: Metadata = {
  title: "Price List",
  description: "Current Emoro Building and Emporo Plumbing rates.",
  robots: { index: false, follow: false, nocache: true },
  referrer: "no-referrer",
};

export default function Page({ params }: { params: Promise<{ token: string }> }) {
  return (
    <Suspense
      fallback={
        <SiteFrame>
          <p className="px-4 pb-16 pt-28 text-sm text-slate-600">Loading</p>
        </SiteFrame>
      }
    >
      <PriceListPage params={params} />
    </Suspense>
  );
}

async function PriceListPage({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const { token } = await params;
  let given = token;
  try {
    given = decodeURIComponent(token);
  } catch {
    notFound();
  }
  if (!priceListTokenAccepted(given)) notFound();

  return (
    <SiteFrame>
      <PriceListView view={buildPriceListView()} />
    </SiteFrame>
  );
}
