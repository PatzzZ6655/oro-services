import { Suspense } from "react";
import { connection } from "next/server";
import { Authed } from "@/app/jobs/authed";
import { QuoteWizard } from "@/components/jobs/quote-wizard";
import { Screen, Spinner } from "@/components/jobs/ui";
import { loadJobPhotoFacts, photoNotesText } from "@/lib/jobs-app/photo-facts";
import { beforePhotoNotes, blindQuoteBrief, customerFacingBrief } from "@/lib/platform/billing/quote-flow";
import { photoJobId } from "@/lib/jobs-app/photo-drive";
import { quoteCreateEnabled } from "@/lib/jobs-app/quote-doc";
import { formalPdfEnabled } from "@/lib/platform/quotes/online/formal-pdf/schema";
import { isBusiness } from "@/lib/jobs-app/types";

export default function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ business?: string; title?: string; address?: string; customer?: string; from?: string; description?: string; pm?: string }>;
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
  searchParams: Promise<{ business?: string; title?: string; address?: string; customer?: string; from?: string; description?: string; pm?: string }>;
}) {
  await connection();
  const { id } = await params;
  const query = await searchParams;
  const business = isBusiness(query.business) ? query.business : "emoro";
  const facts = await loadJobPhotoFacts(business, photoJobId(id), query.title ?? "");
  const photoNotes = query.from === "before" ? beforePhotoNotes(facts) : photoNotesText(facts);
  return (
    <Authed>
      <QuoteWizard
        business={business}
        jobId={id}
        title={query.title ?? ""}
        address={query.address ?? ""}
        customer={query.customer ?? ""}
        initialNotes={blindQuoteBrief({ photoNotes: customerFacingBrief(photoNotes), pmText: customerFacingBrief(query.pm ?? "") })}
        photos={query.from === "before" ? "before" : ""}
        pmText={query.pm ?? ""}
        jobContext={query.description ?? ""}
        createEnabled={quoteCreateEnabled()}
        formalPairEnabled={formalPdfEnabled()&&process.env.PLATFORM_LINK_PERSISTENCE_ENABLED==="1"}
      />
    </Authed>
  );
}
