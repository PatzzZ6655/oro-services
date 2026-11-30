import type { ContactJobInput } from "@/lib/platform/contacts/plan";
import { contactsAutosaveLive } from "@/lib/platform/contacts/upsert";

/** New Job creation. Does nothing unless CONTACTS_AUTOSAVE_LIVE is 1, and never fails the job. */
export async function scheduleNewJobContacts(job: ContactJobInput, actor: string): Promise<void> {
  if (!contactsAutosaveLive()) return;
  try {
    const live = await import("@/lib/platform/contacts/upsert-live");
    await live.runTenantUpsert(job, actor);
  } catch (error) {
    console.error("contacts autosave failed", error instanceof Error ? error.message : "error");
  }
}
