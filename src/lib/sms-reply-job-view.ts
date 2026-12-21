export type SmsJobContact = {
  name: string;
  phone: string;
};

export type SmsOpenJob = {
  business: "emoro" | "emporo";
  jobId: string;
  title: string;
  address: string;
  status: string;
  scheduled: string;
  tenant?: string;
  tenantPhone?: string;
  tenantEmail?: string;
  tenantCount?: number;
  pmEmail?: string;
  vacant?: boolean;
  keyPickupOn?: string;
  keyEmailStatus?: string;
  keysReturned?: boolean;
  customer?: string;
  emergency?: boolean;
  contactParty?: string;
  description?: string;
  createdAt?: string;
  editedAt?: string;
  introEmailStatus?: string;
  introEmailAt?: string;
  emailThreadId?: string;
  emailMsgId?: string;
  departedAt?: string;
  completedAt?: string;
  completionEmailed?: boolean;
  native?: boolean;
  notionPageId?: string;
  contactIds?: string[];
  addressLink?: string;
  calId?: string;
  scheduledEnd?: string;
  customerId?: string;
};

/** Business and the last six characters of the page id, so same-address TEST jobs can be told apart. */
export function smsJobPickerLabel(job: { business: string; jobId: string; address: string; title: string }): string {
  const place = (job.address || job.title).trim();
  const brand = job.business === "emporo" ? "Emporo" : "Emoro";
  const id = job.jobId.replace(/-/g, "").slice(-6);
  return `${place} · ${brand} · ${id}`;
}
