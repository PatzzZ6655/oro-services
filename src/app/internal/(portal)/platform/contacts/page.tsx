import type { Metadata } from "next";
import { ContactsScreen } from "@/components/platform/contacts";
import { requireUser } from "@/lib/auth/current";
import { loadContactsConnection } from "@/lib/platform/contacts/connection";
import { loadContactPreview } from "@/lib/platform/contacts/load";
import { planTenantContacts } from "@/lib/platform/contacts/plan";
import { contactsAutosaveLive } from "@/lib/platform/contacts/upsert";

export const metadata: Metadata = { title: "Tenant contacts" };

export default async function Page({ searchParams }: { searchParams: Promise<{ contacts?: string }> }) {
  await requireUser();
  const query = await searchParams;
  const preview = await loadContactPreview();
  const connection = await loadContactsConnection();
  const notice = query.contacts === "connected" || query.contacts === "failed" || query.contacts === "denied" || query.contacts === "state" || query.contacts === "setup" ? query.contacts : "";
  return <ContactsScreen preview={preview} plan={planTenantContacts(preview.jobs)} connection={connection} notice={notice} autosaveLive={contactsAutosaveLive()} />;
}
