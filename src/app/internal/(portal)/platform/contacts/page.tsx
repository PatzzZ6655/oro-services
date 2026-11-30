import type { Metadata } from "next";
import { ContactsScreen } from "@/components/platform/contacts";
import { loadContactPreview } from "@/lib/platform/contacts/load";
import { planTenantContacts } from "@/lib/platform/contacts/plan";
import { requireUser } from "@/lib/auth/current";

export const metadata: Metadata = { title: "Tenant contacts" };

export default async function Page() {
  await requireUser();
  const preview = await loadContactPreview();
  return <ContactsScreen preview={preview} plan={planTenantContacts(preview.jobs)} />;
}
