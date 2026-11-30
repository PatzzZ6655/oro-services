import type { Metadata } from "next";
import { InvoiceShadowScreen } from "@/components/platform/invoices";
import { requireUser } from "@/lib/auth/current";
import { exampleIssueJobs } from "@/lib/platform/invoices/jobs";
import { recentInvoiceNote } from "@/lib/platform/invoices/recent-live";

export const metadata: Metadata = { title: "Tax invoices" };

export default async function Page() {
  await requireUser();
  const compareNote = await recentInvoiceNote();
  return <InvoiceShadowScreen jobs={exampleIssueJobs} compareNote={compareNote} />;
}
