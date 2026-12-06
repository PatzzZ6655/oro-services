import { Suspense } from "react";
import type { Metadata } from "next";
import { BillingShadowScreen } from "@/components/platform/billing";
import { requireUser } from "@/lib/auth/current";
import { listBillingShadow } from "@/lib/platform/billing/list";

export const metadata: Metadata = { title: "Billing shadow" };

export default function Page() {
  return (
    <Suspense fallback={<p className="px-4 py-16 text-sm text-slate-600">Loading billing shadow…</p>}>
      <Screen />
    </Suspense>
  );
}

async function Screen() {
  await requireUser();
  const loaded = await listBillingShadow();
  return <BillingShadowScreen docs={loaded.docs} flagOn={loaded.flagOn} note={loaded.note} win={loaded.win} />;
}
