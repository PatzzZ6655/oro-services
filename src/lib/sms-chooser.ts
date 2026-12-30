import { tenantWorkDescription, withoutScreenshotNote } from "@/lib/jobs-app/tenant-text";

export type SmsPerson = { name: string; phone: string };

export type SmsTemporaryContact = { name: string; phone: string; note?: string };

export type SmsChooserFields = {
  jobId?: string;
  business?: "emoro" | "emporo";
  status: string;
  vacant: boolean;
  name: string;
  pmName: string;
  brand: string;
  agency: string;
  address: string;
  tenantPhone: string;
  pmPhone: string;
  tenants?: SmsPerson[];
  temporaryContacts?: SmsTemporaryContact[];
  description?: string;
  area?: string;
  time?: string;
  visits?: string;
};

/**
 * Slack and OpenClaw open Messages from these links. Nothing is sent.
 *
 * Status link (no Notion lookup):
 * https://www.orosvc.com/sms?status=In%20Progress&name=Fixture%20Tenant&addr=99%20Fictional%20Road&brand=Emoro%20Building&to=0491570006&pm=Fixture%20PM&pmto=0491570007&vacant=0&agency=Fixture%20PM
 *
 * Job link (authoritative job lookup, read only):
 * https://www.orosvc.com/sms?job=<notion page id>
 *
 * Both stay on /sms and open /sms/choose with the same query.
 * `to` is the tenant number. `pmto` is the property manager number.
 * `vacant=1` means Vacant Collect Keys is checked.
 * A link that only has `to` and `body` still opens Messages straight away.
 */
export function isSmsChooserUrl(url: URL): boolean {
  const params = url.searchParams;
  return params.has("job") || params.has("status") || params.has("addr") || params.has("address");
}

function one(params: URLSearchParams, key: string, max: number): string {
  return (params.get(key) ?? "").replace(/[\u0000-\u001F]+/g, " ").trim().slice(0, max);
}

function peopleFromParams(params: URLSearchParams): SmsPerson[] {
  const listed: SmsPerson[] = [];
  for (const raw of params.getAll("who")) {
    const [name = "", phone = ""] = raw.split("|");
    const person = { name: name.replace(/[\u0000-\u001F]+/g, " ").trim().slice(0, 80), phone: phone.trim().slice(0, 22) };
    if (!person.phone || listed.some((item) => item.phone === person.phone)) continue;
    listed.push(person);
    if (listed.length >= 8) break;
  }
  if (listed.length > 0) return listed;
  const phone = one(params, "to", 22);
  const name = one(params, "name", 80);
  return phone || name ? [{ name, phone }] : [];
}

function temporaryFromParams(params: URLSearchParams): SmsTemporaryContact[] {
  const listed: SmsTemporaryContact[] = [];
  for (const raw of params.getAll("temp")) {
    const [name = "", phone = "", note = ""] = raw.split("|");
    const person = {
      name: name.replace(/[\u0000-\u001F]+/g, " ").trim().slice(0, 80),
      phone: phone.trim().slice(0, 22),
      note: note.replace(/[\u0000-\u001F]+/g, " ").trim().slice(0, 200),
    };
    if (!person.phone || listed.some((item) => item.phone === person.phone)) continue;
    listed.push(person.note ? person : { name: person.name, phone: person.phone });
    if (listed.length >= 8) break;
  }
  return listed;
}

export function smsChooserFromParams(params: URLSearchParams): SmsChooserFields {
  const pmName = one(params, "pm", 80);
  const vacant = params.get("vacant");
  const tenants = peopleFromParams(params);
  const description = tenantWorkDescription((params.get("desc") ?? "").replace(/\u0000/g, "")).slice(0, 4000);
  const brand = one(params, "brand", 40);
  const businessRaw = one(params, "business", 20);
  const business = businessRaw === "emporo" || businessRaw === "emoro" ? businessRaw : brand.toLowerCase().includes("emporo") ? "emporo" as const : brand.toLowerCase().includes("emoro") ? "emoro" as const : undefined;
  return {
    jobId: one(params, "job", 80),
    business,
    status: one(params, "status", 80),
    vacant: vacant === "1" || vacant === "true",
    name: tenants[0]?.name || one(params, "name", 80),
    pmName,
    brand,
    agency: one(params, "agency", 80) || pmName,
    address: one(params, "addr", 200) || one(params, "address", 200),
    tenantPhone: tenants[0]?.phone || one(params, "to", 22),
    pmPhone: one(params, "pmto", 22),
    tenants,
    temporaryContacts: temporaryFromParams(params),
    description,
    area: one(params, "area", 20),
    time: one(params, "time", 20),
    visits: one(params, "visits", 20),
  };
}

/** Notion wins when it has at least as many tenants. Stored chips win over the link. */
export function mergeSmsChooser(fromLink: SmsChooserFields, fromJob: SmsChooserFields, stored: { area?: string; time?: string; visits?: string }, authoritative = false): SmsChooserFields {
  // An old shortcut can contain a removed/muted recipient or the old brand.
  // In Neon-only mode absence is meaningful: never restore identity from the URL.
  if (authoritative) {
    const tenants = (fromJob.tenants ?? []).filter(person => person.phone.trim());
    const temporaryContacts = (fromJob.temporaryContacts ?? []).filter(person => person.phone.trim());
    const storedChosen = Boolean(stored.area || stored.time || stored.visits);
    return { ...fromJob, tenants, temporaryContacts,
      name: tenants[0]?.name || fromJob.name,
      tenantPhone: tenants[0]?.phone || fromJob.tenantPhone,
      area: storedChosen ? stored.area ?? "" : fromLink.area ?? "",
      time: storedChosen ? stored.time ?? "" : fromLink.time ?? "",
      visits: storedChosen ? stored.visits ?? "" : fromLink.visits ?? "" };
  }
  const linkPeople = (fromLink.tenants ?? []).filter((person) => person.phone.trim());
  const jobPeople = (fromJob.tenants ?? []).filter((person) => person.phone.trim());
  const tenants = jobPeople.length >= linkPeople.length && jobPeople.length > 0 ? jobPeople : linkPeople.length > 0 ? linkPeople : jobPeople;
  const jobTemporary = (fromJob.temporaryContacts ?? []).filter((person) => person.phone.trim());
  const linkTemporary = (fromLink.temporaryContacts ?? []).filter((person) => person.phone.trim());
  const temporaryContacts = jobTemporary.length > 0 ? jobTemporary : linkTemporary;
  const primary = tenants[0];
  const storedChosen = Boolean(stored.area || stored.time || stored.visits);
  return {
    ...fromJob,
    jobId: fromJob.jobId || fromLink.jobId,
    business: fromJob.business || fromLink.business,
    status: fromJob.status || fromLink.status,
    vacant: fromJob.vacant,
    name: primary?.name || fromJob.name || fromLink.name,
    pmName: fromJob.pmName || fromLink.pmName,
    brand: fromJob.brand || fromLink.brand,
    agency: fromJob.agency || fromLink.agency,
    address: fromJob.address || fromLink.address,
    tenantPhone: primary?.phone || fromJob.tenantPhone || fromLink.tenantPhone,
    pmPhone: fromJob.pmPhone || fromLink.pmPhone,
    tenants,
    temporaryContacts,
    description: (fromJob.description || fromLink.description || "").trim(),
    area: storedChosen ? stored.area ?? "" : fromLink.area ?? "",
    time: storedChosen ? stored.time ?? "" : fromLink.time ?? "",
    visits: storedChosen ? stored.visits ?? "" : fromLink.visits ?? "",
  };
}

export function appendChooserContext(
  params: URLSearchParams,
  input: {
    jobId?: string;
    business?: string;
    description?: string;
    area?: string;
    time?: string;
    visits?: string;
    tenants?: readonly SmsPerson[];
    temporaryContacts?: readonly SmsTemporaryContact[];
  },
): void {
  const jobId = input.jobId?.trim() ?? "";
  if (jobId) params.set("job", jobId.slice(0, 80));
  const business = input.business?.trim() ?? "";
  if (business === "emoro" || business === "emporo") params.set("business", business);
  const description = tenantWorkDescription((input.description ?? "").replace(/\u0000/g, "")).slice(0, 2000);
  if (description) params.set("desc", description);
  if (input.area?.trim()) params.set("area", input.area.trim().slice(0, 20));
  if (input.time?.trim()) params.set("time", input.time.trim().slice(0, 20));
  if (input.visits?.trim()) params.set("visits", input.visits.trim().slice(0, 20));
  for (const person of input.tenants ?? []) {
    const phone = person.phone.trim();
    if (!phone) continue;
    params.append("who", `${person.name.replace(/[|\u0000-\u001F]+/g, " ").trim().slice(0, 80)}|${phone.slice(0, 22)}`);
  }
  for (const person of input.temporaryContacts ?? []) {
    const phone = person.phone.trim();
    if (!phone) continue;
    const note = (person.note ?? "").replace(/[|\u0000-\u001F]+/g, " ").trim().slice(0, 200);
    params.append("temp", `${person.name.replace(/[|\u0000-\u001F]+/g, " ").trim().slice(0, 80)}|${phone.slice(0, 22)}|${note}`);
  }
}

/** A job link that did not resolve must not open a one-tenant draft from the URL. */
export function smsChooserVisible(jobId: string, found: boolean): boolean {
  return !jobId.trim() || found;
}

export function smsPickToChooser(job: {
  id?: string;
  business?: "emoro" | "emporo";
  status: string;
  vacant: boolean;
  tenantName: string;
  pmName: string;
  brand: string;
  address: string;
  tenantPhone: string;
  pmPhone: string;
  tenants?: SmsPerson[];
  temporaryContacts?: SmsTemporaryContact[];
  description?: string;
}): SmsChooserFields {
  const tenants = job.tenants?.length ? job.tenants : job.tenantPhone ? [{ name: job.tenantName, phone: job.tenantPhone }] : [];
  return {
    jobId: job.id,
    business: job.business,
    status: job.status,
    vacant: job.vacant,
    name: tenants[0]?.name || job.tenantName,
    pmName: job.pmName,
    brand: job.brand,
    agency: job.pmName,
    address: job.address,
    tenantPhone: tenants[0]?.phone || job.tenantPhone,
    pmPhone: job.pmPhone,
    tenants,
    temporaryContacts: job.temporaryContacts,
    description: withoutScreenshotNote(job.description ?? ""),
  };
}
