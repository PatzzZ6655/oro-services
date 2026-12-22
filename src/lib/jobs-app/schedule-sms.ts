import { skipHidesTenantSms } from "@/lib/jobs-app/skip-continue";
import { placeholderKind } from "@/lib/platform/fields";
import { appendChooserContext, type SmsPerson, type SmsTemporaryContact } from "@/lib/sms-chooser";
import { australianSmsNumber } from "@/lib/sms-link";
import { smsTemplateById, suggestTemplates } from "@/lib/sms-templates";

/** Opens the existing SMS chooser. Messages stays closed until Pat taps Open Messages. */
export function scheduleSmsHref(input: {
  status: string;
  vacant: boolean;
  tenantName: string;
  tenantEmail: string;
  tenantPhone: string;
  pmName: string;
  pmPhone: string;
  brand: string;
  address: string;
  agency?: string;
  jobId?: string;
  business?: string;
  description?: string;
  area?: string;
  time?: string;
  visits?: string;
  tenants?: readonly (SmsPerson & { email?: string })[];
  temporaryContacts?: readonly SmsTemporaryContact[];
}): string {
  const keyJob = input.vacant || skipHidesTenantSms({ vacant: input.vacant, status: input.status });
  const suggestions = suggestTemplates(input.status, { vacant: keyJob });
  if (suggestions.length === 0) return "";
  const audience = smsTemplateById(suggestions[0]?.id ?? "")?.audience ?? "tenant";
  const needsPm = keyJob || audience === "pm";
  if (needsPm) {
    if (!australianSmsNumber(input.pmPhone)) return "";
  } else if (!bookableTenants(input).length && !(input.temporaryContacts ?? []).some((person) => australianSmsNumber(person.phone))) {
    return "";
  }
  const params = new URLSearchParams();
  const status = input.status.trim();
  if (status) params.set("status", status);
  if (keyJob) params.set("vacant", "1");
  if (input.tenantName.trim()) params.set("name", input.tenantName.trim());
  if (input.address.trim()) params.set("addr", input.address.trim());
  if (input.brand.trim()) params.set("brand", input.brand.trim());
  if (input.tenantPhone.trim()) params.set("to", input.tenantPhone.trim());
  if (input.pmName.trim()) params.set("pm", input.pmName.trim());
  if (input.pmPhone.trim()) params.set("pmto", input.pmPhone.trim());
  const agency = (input.agency ?? input.pmName).trim();
  if (agency) params.set("agency", agency);
  const people = bookableTenants(input);
  appendChooserContext(params, {
    jobId: input.jobId,
    business: input.business,
    description: input.description,
    area: input.area,
    time: input.time,
    visits: input.visits,
    tenants: people.length > 1 ? people : undefined,
    temporaryContacts: input.temporaryContacts,
  });
  return `/sms?${params.toString()}`;
}

function bookableTenants(input: {
  tenantName: string;
  tenantEmail: string;
  tenantPhone: string;
  tenants?: readonly (SmsPerson & { email?: string })[];
}): SmsPerson[] {
  const listed = input.tenants?.length
    ? input.tenants
    : [{ name: input.tenantName, phone: input.tenantPhone, email: input.tenantEmail }];
  const people: SmsPerson[] = [];
  for (const person of listed) {
    if (placeholderKind(person.name, person.email ?? "")) continue;
    if (!australianSmsNumber(person.phone)) continue;
    if (people.some((item) => item.phone === person.phone)) continue;
    people.push({ name: person.name, phone: person.phone });
  }
  return people;
}
