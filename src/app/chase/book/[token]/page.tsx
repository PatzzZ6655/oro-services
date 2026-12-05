import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { ChaseBookForm } from "@/components/platform/chase-pages";
import { readChasePageToken } from "@/lib/job-status/chase";
import { loadChase, openChaseQuery } from "@/lib/job-status/chase-store";

export const metadata: Metadata = { title: "约时间", robots: { index: false, follow: false } };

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
  if (!page || page.kind !== "book") return <main className="mx-auto max-w-lg px-4 py-8 text-base text-slate-800">这个链接无效或已过期。</main>;
  const opened = await openChaseQuery().catch(() => ({ note: "The test database is not connected." }));
  if ("note" in opened) return <main className="mx-auto max-w-lg px-4 py-8 text-base text-slate-800">{opened.note}</main>;
  const chase = await loadChase(opened.query, page.chaseId);
  if (!chase || chase.jobId !== page.jobId) return <main className="mx-auto max-w-lg px-4 py-8 text-base text-slate-800">找不到这条跟进。</main>;
  return (
    <main className="mx-auto flex max-w-lg flex-col px-4 py-8">
      <h1 className="text-2xl font-semibold text-brand-navy">已回复，约时间</h1>
      <p className="mt-2 text-base text-slate-800">{chase.address || "（没有地址）"}</p>
      <p className="mt-1 text-sm text-slate-600">{chase.tenantName || "（没有名字）"} · {chase.phone || "（没有电话）"}</p>
      <ChaseBookForm token={token} />
    </main>
  );
}
