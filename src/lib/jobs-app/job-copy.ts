import type { Business } from "@/lib/jobs-app/types";

export type JobCopyPrefill = {
  business: Business;
  address: string;
  tenants: { name: string; phone: string; email: string }[];
  pmAgency: string;
  pmEmail: string;
  vacant: boolean;
};

/** Fields the new-job form may copy. Description, job type, and the work list are not included. */
export function jobCopyPrefill(job: {
  business: Business;
  address: string;
  customer: string;
  pmEmail: string;
  vacant: boolean;
  keyPickupDate?: string;
  contacts: readonly { role: string; name: string; phone: string; email: string }[];
}): JobCopyPrefill {
  const tenants = job.contacts
    .filter((contact) => contact.role === "tenant" && (contact.name.trim() || contact.phone.trim() || contact.email.trim()))
    .map((contact) => ({ name: contact.name.trim(), phone: contact.phone.trim(), email: contact.email.trim() }));
  return {
    business: job.business,
    address: job.address.trim(),
    tenants,
    pmAgency: job.customer.trim(),
    pmEmail: job.pmEmail.trim(),
    vacant: job.vacant || Boolean((job.keyPickupDate ?? "").trim()),
  };
}
