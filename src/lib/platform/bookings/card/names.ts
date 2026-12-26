import { firstName } from "@/lib/jobs-app/contact-groups";
import { smsAgencyName } from "@/lib/sms-reply-tenants";

/** Greet the tenant by first name only. A stored full name never keeps the surname. */
export function bookingTenantFirstName(value: string): string {
  return firstName(value);
}

export function bookingGreeting(tenantFirstName: string): string {
  const who = bookingTenantFirstName(tenantFirstName);
  return who ? `Hi ${who}` : "Hi";
}

/**
 * Agency is named by company only.
 * "Barry Plant - Jane Gao" becomes "Barry Plant". A PM person's name is never kept.
 */
export function bookingAgencyCompanyName(value: string): string {
  return smsAgencyName(value);
}
