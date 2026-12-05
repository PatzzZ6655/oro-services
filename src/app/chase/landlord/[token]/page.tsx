import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { LandlordForm } from "@/components/platform/landlord-form";
import { readChasePageToken } from "@/lib/job-status/chase";
import { openChaseQuery } from "@/lib/job-status/chase-store";

export const metadata: Metadata = { title: "联系房东", robots: { index: false, follow: false } };

export default function Page({ params }: { params: Promise<{ token: string }> }) {
  return (
    <Suspense fallback={<p className="px-4 py-8 text-sm text-slate-600">Loading</p>}>
      <Landlord params={params} />
    </Suspense>
  );
}

async function Landlord({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const { token } = await params;
  const page = readChasePageToken(decodeURIComponent(token), process.env.TELEGRAM_WEBHOOK_SECRET ?? "");
  if (!page || page.kind !== "landlord") return <main className="mx-auto max-w-lg px-4 py-8 text-base text-slate-800">这个链接无效或已过期。</main>;
  let address = "";
  try {
    const opened = await openChaseQuery();
    if (!("note" in opened)) {
      const rows = await opened.query<{ address: string | null }>(`SELECT address FROM platform.tenant_chases WHERE id = $1`, [page.chaseId]);
      address = rows[0]?.address ?? "";
    }
  } catch {
    address = "";
  }
  return (
    <main className="mx-auto flex max-w-lg flex-col px-4 py-8">
      <h1 className="text-2xl font-semibold text-brand-navy">联系房东</h1>
      <p className="mt-2 text-sm text-slate-600">姓名和电话必填。邮箱可不填。照片读出来之后先核对再保存。不会删除已有的照片。</p>
      <LandlordForm token={token} address={address} />
    </main>
  );
}
