import { Suspense } from "react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { Authed } from "@/app/jobs/authed";
import { IntroRetryScreen } from "@/components/jobs/intro-retry-screen";
import { Screen, Spinner } from "@/components/jobs/ui";
import { isBusiness } from "@/lib/jobs-app/types";

export const metadata: Metadata = { title: "Intro email" };

export default function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ business?: string }>;
}) {
  return (
    <Suspense fallback={<Screen title="Intro email"><Spinner label="Opening" /></Screen>}>
      <IntroPage params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function IntroPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ business?: string }>;
}) {
  await connection();
  const { id } = await params;
  const query = await searchParams;
  const business = isBusiness(query.business) ? query.business : "emoro";
  return (
    <Authed>
      <IntroRetryScreen id={id} business={business} />
    </Authed>
  );
}
