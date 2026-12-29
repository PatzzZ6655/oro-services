import { Suspense } from "react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { OnlineQuotePage, OnlineQuoteUnavailable } from "@/components/quote/online-quote";
import { quoteLinkUnavailableMessage } from "@/lib/platform/quotes/online/lifecycle";
import { onlineQuoteStore } from "@/lib/platform/quotes/online/runtime";
import { readPublicQuote } from "@/lib/platform/quotes/online/service";

export const metadata: Metadata = {
  title: "Quotation",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function Page({ params }: { params: Promise<{ token: string }> }) {
  return (
    <Suspense fallback={<main className="mx-auto max-w-lg px-5 py-10 text-sm text-slate-600">Loading quotation…</main>}>
      <QuoteTokenPage params={params} />
    </Suspense>
  );
}

async function QuoteTokenPage({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const { token } = await params;
  let given = token;
  try {
    given = decodeURIComponent(token);
  } catch {
    return <OnlineQuoteUnavailable message={quoteLinkUnavailableMessage()} />;
  }
  const view = await onlineQuoteStore().then(store=>readPublicQuote(given,{store})).catch(()=>({available:false as const,state:"unavailable" as const,message:quoteLinkUnavailableMessage()}));
  if (!view.available) return <OnlineQuoteUnavailable message={view.message} />;
  return <OnlineQuotePage token={given} initial={view} />;
}
