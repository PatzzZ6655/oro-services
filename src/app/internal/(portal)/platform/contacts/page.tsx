import type { Metadata } from "next";
import { ContactsScreen } from "@/components/platform/contacts";
import { requireUser } from "@/lib/auth/current";
import { loadContactsConnection } from "@/lib/platform/contacts/connection";
import { loadContactPreview } from "@/lib/platform/contacts/load";
import { planTenantContacts } from "@/lib/platform/contacts/plan";
import { neonOnlyOn } from "@/lib/platform/cutover/flags";
import { contactsAutosaveLive, jobForPlan } from "@/lib/platform/contacts/upsert";

export const metadata: Metadata = { title: "Tenant contacts" };

export default async function Page({ searchParams }: { searchParams: Promise<{ contacts?: string }> }) {
  await requireUser();
  const query = await searchParams;
  const directoryOnly = neonOnlyOn();
  const preview = directoryOnly
    ? { source: "fixture" as const, note: "", jobs: [] }
    : await loadContactPreview();
  const connection = await loadContactsConnection();
  const notice = query.contacts === "connected" || query.contacts === "failed" || query.contacts === "denied" || query.contacts === "state" || query.contacts === "setup" ? query.contacts : "";
  const jobs = preview.jobs.map(jobForPlan);
  return <ContactsScreen preview={{ ...preview, jobs }} plan={planTenantContacts(jobs)} connection={connection} notice={notice} autosaveLive={!directoryOnly && contactsAutosaveLive()} directoryOnly={directoryOnly} />;
}
