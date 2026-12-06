import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { departRedirectTarget } from "@/lib/jobs-app/depart-redirect";

export const metadata: Metadata = { title: "Depart" };

/** Old Depart links open SMS reply for the same job. Departure itself is the button on that page. */
export default function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return (
    <Suspense fallback={null}>
      <Go searchParams={searchParams} />
    </Suspense>
  );
}

async function Go({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await connection();
  redirect(departRedirectTarget(await searchParams));
  return null;
}
