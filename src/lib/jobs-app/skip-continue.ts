/** After Skip, hide the tenant text when the job is vacant or a key pickup. */
export function skipHidesTenantSms(input: { vacant?: boolean; status?: string; text?: string }): boolean {
  if (input.vacant) return true;
  const status = (input.status ?? "").trim();
  if (status === "Quoting (Collect Key)" || status === "Job Key Appointing" || status === "In Progress (Collect Key)") return true;
  return /\bvacant\b|collect keys|key pickup|pick up the keys/i.test(input.text ?? "");
}

/** The job page for the id returned when the work order was created. */
export function jobRecordHref(business: string, jobId: string): string {
  const id = jobId.trim();
  if (!id) return "";
  return `/jobs/job/${encodeURIComponent(id)}?business=${encodeURIComponent(business)}`;
}

/** Status-aware chooser. No job lookup, so a missing Notion read still opens the text. */
export function firstContactChooserHref(input: {
  status?: string;
  name: string;
  address: string;
  brand: string;
  phone: string;
  pmName?: string;
  pmPhone?: string;
  agency?: string;
}): string {
  const params = new URLSearchParams();
  const status = input.status?.trim() ?? "";
  if (status) params.set("status", status);
  if (input.name.trim()) params.set("name", input.name.trim());
  if (input.address.trim()) params.set("addr", input.address.trim());
  if (input.brand.trim()) params.set("brand", input.brand.trim());
  if (input.phone.trim()) params.set("to", input.phone.trim());
  if (input.pmName?.trim()) params.set("pm", input.pmName.trim());
  if (input.pmPhone?.trim()) params.set("pmto", input.pmPhone.trim());
  if (input.agency?.trim()) params.set("agency", input.agency.trim());
  return `/sms/choose?${params.toString()}`;
}
