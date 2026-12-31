import { skipHidesTenantSms } from "@/lib/jobs-app/skip-continue";
import { appendChooserContext, type SmsPerson, type SmsTemporaryContact } from "@/lib/sms-chooser";
import { usableContactPhone } from "@/lib/jobs-app/contact-review";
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
  const people = keyJob ? [] : bookableTenants(input);
  const temporaryContacts = keyJob ? [] : (input.temporaryContacts ?? []).filter(usableContactPhone);
  const pmPhone = usableContactPhone({name:input.pmName,phone:input.pmPhone}) ? input.pmPhone.trim() : "";
  if (needsPm) {
    if (!pmPhone) return "";
  } else if (!people.length && !temporaryContacts.length) {
    return "";
  }
  const params = new URLSearchParams();
  const status = input.status.trim();
  if (status) params.set("status", status);
  if (keyJob) params.set("vacant", "1");
  if (people[0]?.name.trim()) params.set("name", people[0].name.trim());
  if (input.address.trim()) params.set("addr", input.address.trim());
  if (input.brand.trim()) params.set("brand", input.brand.trim());
  if (people[0]?.phone.trim()) params.set("to", people[0].phone.trim());
  if (input.pmName.trim()) params.set("pm", input.pmName.trim());
  if (pmPhone) params.set("pmto", pmPhone);
  const agency = (input.agency ?? input.pmName).trim();
  if (agency) params.set("agency", agency);
  appendChooserContext(params, {
    jobId: input.jobId,
    business: input.business,
    description: input.description,
    area: input.area,
    time: input.time,
    visits: input.visits,
    tenants: people.length > 1 ? people : undefined,
    temporaryContacts,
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
    if (!usableContactPhone(person)) continue;
    if (people.some((item) => item.phone === person.phone)) continue;
    people.push({ name: person.name, phone: person.phone });
  }
  return people;
}
