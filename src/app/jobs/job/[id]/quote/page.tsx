import { Suspense } from "react";
import { connection } from "next/server";
import { Authed } from "@/app/jobs/authed";
import { QuoteWizard } from "@/components/jobs/quote-wizard";
import { Screen, Spinner } from "@/components/jobs/ui";
import { isBusiness } from "@/lib/jobs-app/types";

export default function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ business?: string; title?: string; address?: string; customer?: string }>;
}) {
  return (
    <Suspense fallback={<Screen title="Quote"><Spinner label="Opening" /></Screen>}>
      <QuotePage params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function QuotePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ business?: string; title?: string; address?: string; customer?: string }>;
}) {
  await connection();
  const { id } = await params;
  const query = await searchParams;
  const business = isBusiness(query.business) ? query.business : "emoro";
  return (
    <Authed>
      <QuoteWizard business={business} jobId={id} title={query.title ?? ""} address={query.address ?? ""} customer={query.customer ?? ""} />
    </Authed>
  );
}
