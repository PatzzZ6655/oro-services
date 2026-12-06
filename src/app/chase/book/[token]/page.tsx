import type { Metadata } from "next";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { readChasePageToken } from "@/lib/job-status/chase";

export const metadata: Metadata = { title: "Schedule", robots: { index: false, follow: false } };

export default function Page({ params }: { params: Promise<{ token: string }> }) {
  return (
    <Suspense fallback={<p className="px-4 py-8 text-sm text-slate-600">Loading</p>}>
      <Book params={params} />
    </Suspense>
  );
}

async function Book({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const { token } = await params;
  const page = readChasePageToken(decodeURIComponent(token), process.env.TELEGRAM_WEBHOOK_SECRET ?? "");
  if (!page || page.kind !== "book") return <main className="mx-auto max-w-lg px-4 py-8 text-base">这个链接无效或已过期。</main>;
  redirect(`/jobs/schedule?job=${encodeURIComponent(page.jobId)}&t=${encodeURIComponent(token)}`);
}
