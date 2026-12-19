import { contactCardName, type ContactRole } from "@/lib/jobs-app/contact-groups";

export function contactSaved(status: string): boolean {
  return status.trim().toLowerCase() === "saved";
}

/** Pending is the only state that is still saving. An empty status means nothing was started. */
export function contactSaveLine(status: string): string {
  const value = status.trim();
  if (contactSaved(value)) return "Saved in Google";
  if (value.toLowerCase() === "pending") return "saving contact";
  return value;
}

export function contactDisplay(contact: { name: string; role: ContactRole }, address: string): string {
  return contactCardName(contact.name, address, contact.role);
}
