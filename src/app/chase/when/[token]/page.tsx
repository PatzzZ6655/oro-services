import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { ChaseWhenForm } from "@/components/platform/chase-pages";
import { readChasePageToken } from "@/lib/job-status/chase";

export const metadata: Metadata = { title: "改时间", robots: { index: false, follow: false } };

export default function Page({ params }: { params: Promise<{ token: string }> }) {
  return (
    <Suspense fallback={<p className="px-4 py-8 text-sm text-slate-600">Loading</p>}>
      <When params={params} />
    </Suspense>
  );
}

async function When({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const { token } = await params;
  const page = readChasePageToken(decodeURIComponent(token), process.env.TELEGRAM_WEBHOOK_SECRET ?? "");
  if (!page || page.kind !== "when") return <main className="mx-auto max-w-lg px-4 py-8 text-base text-slate-800">这个链接无效或已过期。</main>;
  return (
    <main className="mx-auto flex max-w-lg flex-col px-4 py-8">
      <h1 className="text-2xl font-semibold text-brand-navy">改时间</h1>
      <p className="mt-2 text-base text-slate-800">时间可以不填。只选日期就是全天，当天 18:00 再问。日历是影子计划。邮件只是草稿。</p>
      <ChaseWhenForm token={token} />
    </main>
  );
}
