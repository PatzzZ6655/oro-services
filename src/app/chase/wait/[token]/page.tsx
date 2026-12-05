import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { ChaseWaitForm } from "@/components/platform/chase-pages";
import { readChasePageToken } from "@/lib/job-status/chase";
import { waitPageLine } from "@/lib/job-status/wait-copy";

export const metadata: Metadata = { title: "等一等", robots: { index: false, follow: false } };

export default function Page({ params }: { params: Promise<{ token: string }> }) {
  return (
    <Suspense fallback={<p className="px-4 py-8 text-sm text-slate-600">Loading</p>}>
      <Wait params={params} />
    </Suspense>
  );
}

async function Wait({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const { token } = await params;
  const page = readChasePageToken(decodeURIComponent(token), process.env.TELEGRAM_WEBHOOK_SECRET ?? "");
  if (!page || page.kind !== "wait") return <main className="mx-auto max-w-lg px-4 py-8 text-base text-slate-800">这个链接无效或已过期。</main>;
  return (
    <main className="mx-auto flex max-w-lg flex-col px-4 py-8">
      <h1 className="text-2xl font-semibold text-brand-navy">PM 让等</h1>
      <p className="mt-2 text-base text-slate-800">日期可以不填。不填的话，14 天后再提醒，之后每 14 天一次。</p>
      <p className="mt-1 text-sm text-slate-600">{waitPageLine(process.env)}</p>
      <ChaseWaitForm token={token} />
    </main>
  );
}
