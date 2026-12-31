import { hiddenPhone } from "@/lib/platform/jobs/edit";
import { placeholderTenantEmail, placeholderTenantName } from "@/lib/platform/contacts/plan";
import { australianSmsNumber } from "@/lib/sms-link";
import { introEmailAddress } from "@/lib/jobs-app/intro-email";

/** Validate the stored channel, not whether an unverified user-entered address is deliverable. */
type ContactChannel = { name?: string; phone?: string; email?: string; phoneMuted?: boolean; emailMuted?: boolean };

function placeholderName(name: string): boolean {
  return placeholderTenantName(name) || /^(?:unknown|unknow|vacant)\b/i.test(name.trim());
}

export function usableContactPhone(contact: ContactChannel): boolean {
  const phone = contact.phone ?? "";
  return !contact.phoneMuted && !placeholderName(contact.name ?? "") && !hiddenPhone(phone) && Boolean(australianSmsNumber(phone));
}

export function usableContactEmail(contact: ContactChannel): boolean {
  const email = contact.email ?? "";
  return !contact.emailMuted && !placeholderName(contact.name ?? "") && !placeholderTenantEmail(email) && Boolean(introEmailAddress(email));
}

/** Only unbooked tenant-access work requires this suggestion. Never infer vacant from missing contacts. */
export function contactReviewBeforeBooking(input: {
  status?: string; contactParty?: string; vacant?: boolean;
  scheduled?: string; departedAt?: string; visitDepartedAt?: string; completedAt?: string; openDeparture?: boolean;
  hasPhone: boolean; hasEmail: boolean;
}): boolean {
  if (input.vacant || input.hasPhone || input.hasEmail || input.openDeparture || input.scheduled?.trim() ||
      input.departedAt?.trim() || input.visitDepartedAt?.trim() || input.completedAt?.trim()) return false;
  if (/^(?:owner|landlord|pm|property manager)$/i.test((input.contactParty ?? "").trim())) return false;
  const status = (input.status ?? "").trim();
  if (/scheduled|collect key|key appointing|awaiting approval/i.test(status)) return false;
  return /^(?:new work order|quoting|quote \(approved\)|contacting tenant(?:\b.*)?|time confirming|(?:quoting|in progress|aftercare) \((?:contacting tenant|time confirming)\))$/i.test(status);
}

export const contactReviewLabel = "Review contact details";
export function contactBookingAction(id?: string): boolean {
  return id === "intro" || id === "sms" || id === "book";
}
