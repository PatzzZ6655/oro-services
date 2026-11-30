import type { Metadata } from "next";
import { InvoiceShadowScreen } from "@/components/platform/invoices";
import { requireUser } from "@/lib/auth/current";

export const metadata: Metadata = { title: "Tax invoice shadow" };

export default async function Page() {
  await requireUser();
  return <InvoiceShadowScreen />;
}
