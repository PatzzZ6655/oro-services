import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";

export const metadata: Metadata = { title: "Depart" };

/** Old Depart links open SMS reply for the same job. Departure itself is the button on that page. */
export default function Page({ searchParams }: { searchParams: Promise<{ job?: string }> }) {
  return (
    <Suspense fallback={null}>
      <Go searchParams={searchParams} />
    </Suspense>
  );
}

async function Go({ searchParams }: { searchParams: Promise<{ job?: string }> }) {
  await connection();
  const job = ((await searchParams).job ?? "").replace(/[^\w-]/g, "").slice(0, 80);
  const params = new URLSearchParams({ depart: "1" });
  if (job) params.set("job", job);
  redirect(`/internal/sms-reply?${params.toString()}`);
  return null;
}
