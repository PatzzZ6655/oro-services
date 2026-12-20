import { firstName, notionSelectName } from "@/lib/jobs-app/contact-groups";
import { setupFromForm, setupReady, type NewJobSetup } from "@/lib/jobs-app/new-job-setup";
import { normalisePropertyAddress } from "@/lib/jobs-app/job-place";
import { readNewJobText, readTenantsField, tenantHasDetail, type JobTenant } from "@/lib/jobs-app/new-job-text";
import { normalizePhone } from "@/lib/jobs-app/phones";
import { isBusiness, type Business } from "@/lib/jobs-app/types";
import { cleanVoucherCode, type VoucherStatus } from "@/lib/jobs-app/voucher";
import { nativePathOpen, realSwitchOn } from "@/lib/platform/real-switch";
import { isTestJob } from "@/lib/platform/test-job";
import { withoutScreenshotNote } from "@/lib/jobs-app/tenant-text";

/** Off unless the env is exactly 1. Real jobs stay on Make even when this is on. */
export function nativeNewJobEnabled(env: object = process.env): boolean {
  return (env as { PLATFORM_NATIVE_NEW_JOB?: string }).PLATFORM_NATIVE_NEW_JOB === "1";
}

export function formPhones(form: FormData): string[] {
  const listed = readTenantsField(form.get("tenants"));
  const rawPhone = form.get("phone");
  const typed = typeof rawPhone === "string" ? rawPhone : "";
  return [typed, ...listed.map((row) => row.phone)].map((value) => value.trim()).filter(Boolean);
}

/** The native path runs only for a TEST job, and only when the flag is exactly on. */
export function nativeNewJobAllowed(form: FormData, env: object = process.env): boolean {
  return nativePathOpen({ enabled: nativeNewJobEnabled(env), testJob: isTestJob(formPhones(form)), real: realSwitchOn(env, "newJob") });
}

export type NativeTenant = JobTenant & { role: "Tenant" };

export type NativeNewJobInput = {
  business: Business;
  address: string;
  description: string;
  notes: string;
  workOrderNumber: string;
  voucherCode: string;
  hasImages: boolean;
  tenants: NativeTenant[];
  pmName: string;
  pmAgency: string;
  pmEmail: string;
  pmPhone: string;
  customerId: string;
  addNewCustomer: boolean;
  setup: NewJobSetup;
};

function oneLine(value: string, max: number): string {
  return value.replace(/[\u0000-\u001F]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

/** Make drops a work-order value that is really a voucher code (EMB- / EMP-, 10 characters) or the same as the voucher. */
export function storedWorkOrder(workOrder: string, voucher: string): string {
  const wo = oneLine(workOrder, 80);
  const code = cleanVoucherCode(voucher);
  if (!wo) return "";
  if (code && wo.toUpperCase() === code) return "";
  const compact = wo.toUpperCase().replace(/\s+/g, "");
  if (compact.length === 10 && (compact.startsWith("EMB-") || compact.startsWith("EMP-"))) return "";
  return wo;
}

/** Make's job title: first word of the tenant, the address, then the first 40 characters of the description. */
export function makeJobTitle(tenantName: string, address: string, description: string): string {
  const first = oneLine(tenantName, 80).split(" ")[0] || "Tenant";
  const scope = oneLine(description, 1500).slice(0, 40);
  return `${first}_ ${address} _${scope}`.slice(0, 200);
}

/** Agency and name join the way Make builds the Customer title. */
export function customerTitle(agency: string, name: string): string {
  const company = oneLine(agency, 80);
  const person = oneLine(name, 80);
  if (company && person && company.toLocaleLowerCase() === person.toLocaleLowerCase()) return company.slice(0, 200);
  if (company && person) return `${company} - ${person}`.slice(0, 200);
  return (person || company || "Unknown PM").slice(0, 200);
}

export function jobDescriptionText(input: {
  description: string;
  notes: string;
  hasImages: boolean;
  voucherCode: string;
  voucherStatus: VoucherStatus;
}): string {
  const desc = oneLine(withoutScreenshotNote(input.description), 1500);
  const notes = input.notes.replace(/\r\n/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, 1800);
  const lines = [desc];
  if (input.voucherCode && input.voucherStatus !== "none" && input.voucherStatus !== "redeemed") {
    lines.push(`Voucher ${input.voucherCode} entered but NOT applied (${input.voucherStatus})`);
  }
  const body = lines.filter((line, index) => index === 0 || line).join("\n").replace(/^\n/, "");
  const withNotes = notes ? `${body}${body ? "\n" : ""}Notes: ${notes}` : body;
  return withNotes.slice(0, 1900);
}

/** Phone strings Make searches before it creates another tenant. */
export function phoneLookupValues(raw: string): string[] {
  const trimmed = raw.trim();
  const digits = trimmed.replace(/\D/g, "");
  let national = digits;
  if (national.startsWith("61")) national = national.slice(2);
  else if (national.startsWith("0")) national = national.slice(1);
  const values = new Set<string>();
  if (trimmed) values.add(trimmed);
  if (!national) return [...values];
  values.add(`0${national}`);
  values.add(`+61${national}`);
  if (national.length >= 9) {
    values.add(`0${national.slice(0, 3)} ${national.slice(3, 6)} ${national.slice(6, 9)}`);
    values.add(`0${national.slice(0, 1)} ${national.slice(1, 5)} ${national.slice(5, 9)}`);
  }
  return [...values];
}

export function readNativeNewJob(form: FormData): { ok: true; input: NativeNewJobInput } | { ok: false; message: string } {
  const business = form.get("business");
  if (!isBusiness(business)) return { ok: false, message: "Choose Emoro or Emporo." };
  const text = readNewJobText(form);
  const listed = typeof form.get("tenants") === "string" ? readTenantsField(form.get("tenants")) : null;
  const tenants = (listed ?? [{ name: text.tenantName, phone: text.phone, email: "" }])
    .filter(tenantHasDetail)
    .slice(0, 8)
    .map((row) => ({ ...row, role: "Tenant" as const }));
  const address = normalisePropertyAddress(text.address);
  const images = form.getAll("images").filter((item) => typeof item !== "string" && item.size > 0);
  const setup = setupFromForm(form);
  if (!address) return { ok: false, message: "No address was read. Try a clearer screenshot." };
  if (tenants.length === 0 && images.length === 0 && setup.access !== "vacant") return { ok: false, message: "Enter a name or a phone." };
  if (!text.description && images.length === 0) return { ok: false, message: "Enter a description." };
  const voucherCode = cleanVoucherCode(typeof form.get("voucher") === "string" ? form.get("voucher") as string : "");
  const missing = form.has("jobType") ? setupReady(setup) : "";
  if (missing) return { ok: false, message: missing };
  return {
    ok: true,
    input: {
      business,
      address,
      description: text.description,
      notes: text.notes,
      workOrderNumber: storedWorkOrder(text.workOrderNumber, voucherCode),
      voucherCode,
      hasImages: images.length > 0,
      tenants,
      pmName: oneLine(typeof form.get("pmName") === "string" ? form.get("pmName") as string : "", 80),
      pmAgency: oneLine(typeof form.get("pmAgency") === "string" ? form.get("pmAgency") as string : "", 80),
      pmEmail: oneLine(typeof form.get("pmEmail") === "string" ? form.get("pmEmail") as string : "", 120),
      pmPhone: oneLine(typeof form.get("pmPhone") === "string" ? form.get("pmPhone") as string : "", 40),
      customerId: oneLine(typeof form.get("customerId") === "string" ? form.get("customerId") as string : "", 40).replace(/-/g, ""),
      addNewCustomer: form.get("addNewCustomer") === "1",
      setup: { ...setup, jobType: setup.jobType || "direct" },
    },
  };
}

export function tenantSelectName(): string {
  return notionSelectName("tenant");
}

/** Two rows are the same person when the spoken first name matches. A blank name stays on the phone match. */
export function sameSpokenPerson(left: string, right: string): boolean {
  const a = firstName(left).toLocaleLowerCase();
  const b = firstName(right).toLocaleLowerCase();
  if (!a || !b) return true;
  return a === b;
}

/** Drop one leading TEST marker, then compare the whole name. "Pat Test" is not "TEST Pat". */
export function tenantNameKey(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const body = words[0]?.toLocaleUpperCase() === "TEST" && words.length > 1 ? words.slice(1) : words;
  return body.join(" ").toLocaleLowerCase();
}

/**
 * Reuse a contact only when the typed name is that contact's name.
 * A different full name gets a new page. The existing contact is not renamed.
 */
export function chooseTenantMatch<T extends { title: string }>(found: readonly T[], name: string): T | null {
  if (found.length === 0) return null;
  if (!name.trim()) return found[0] ?? null;
  const wanted = tenantNameKey(name);
  if (!wanted) return found[0] ?? null;
  return found.find((page) => tenantNameKey(page.title) === wanted) ?? null;
}

export const platformCopyFailure = "The job was written to Notion, but the platform copy did not save. Nothing was sent.";

/** A typed agency or phone with no PM name, email, or chosen client does not create a customer. */
export function shouldCreateCustomer(input: Pick<NativeNewJobInput, "pmName" | "pmEmail" | "customerId">): boolean {
  return Boolean(input.customerId || input.pmName || input.pmEmail.includes("@"));
}

/** Agency or phone alone can still identify an existing customer. */
export function shouldLookUpCustomer(input: Pick<NativeNewJobInput, "pmName" | "pmAgency" | "pmEmail" | "pmPhone" | "customerId" | "addNewCustomer">): boolean {
  return Boolean(input.customerId || input.addNewCustomer || input.pmName || input.pmAgency || input.pmPhone || input.pmEmail.includes("@"));
}

export type CustomerRecord = {
  id: string;
  name: string;
  phone: string;
  email: string;
  company: string;
};

export type CustomerScan = Pick<NativeNewJobInput, "customerId" | "pmName" | "pmAgency" | "pmEmail" | "pmPhone">;

export type CustomerMatch =
  | { status: "matched"; customer: CustomerRecord }
  | { status: "ambiguous"; customers: CustomerRecord[] }
  | { status: "none" }
  | { status: "missing-id" };

export function customerTextKey(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/[^a-z0-9@.+]+/g, " ").replace(/\s+/g, " ").trim();
}

export function customerPhoneKey(value: string): string {
  const normalized = normalizePhone(value);
  if (normalized) return normalized;
  const digits = value.replace(/\D/g, "");
  return digits.length >= 8 ? digits : "";
}

function customerIdKey(value: string): string {
  return value.replace(/-/g, "").toLowerCase();
}

function titleParts(name: string): { agency: string; person: string } {
  const split = name.split(/\s+[-–—]\s+/);
  if (split.length < 2) return { agency: "", person: name };
  return { agency: split[0] ?? "", person: split.slice(1).join(" - ") };
}

function nameMatches(row: CustomerRecord, scan: CustomerScan): boolean {
  const wanted = customerTextKey(scan.pmName);
  if (!wanted) return false;
  const stored = customerTextKey(row.name);
  const person = customerTextKey(titleParts(row.name).person);
  const title = customerTextKey(customerTitle(scan.pmAgency, scan.pmName));
  return stored === wanted || person === wanted || stored === title || stored.endsWith(` ${wanted}`);
}

function agencyMatches(row: CustomerRecord, agency: string): boolean {
  const wanted = customerTextKey(agency);
  if (!wanted) return false;
  const company = customerTextKey(row.company);
  const stored = customerTextKey(row.name);
  const titleAgency = customerTextKey(titleParts(row.name).agency);
  return company === wanted || stored === wanted || titleAgency === wanted || stored.startsWith(`${wanted} `);
}

function sameCustomer(left: CustomerRecord, right: CustomerRecord): boolean {
  return customerIdKey(left.id) === customerIdKey(right.id);
}

/**
 * Link a scanned customer only when the available details identify exactly one existing customer.
 * A shared email or a shared agency stays ambiguous unless another detail narrows it to one.
 */
export function matchScannedCustomer(rows: readonly CustomerRecord[], scan: CustomerScan): CustomerMatch {
  if (scan.customerId) {
    const wanted = customerIdKey(scan.customerId);
    const chosen = rows.find((row) => customerIdKey(row.id) === wanted);
    return chosen ? { status: "matched", customer: chosen } : { status: "missing-id" };
  }

  const signals: CustomerRecord[][] = [];
  const email = scan.pmEmail.includes("@") ? scan.pmEmail.trim().toLowerCase() : "";
  if (email) signals.push(rows.filter((row) => row.email.trim().toLowerCase() === email));
  const phone = customerPhoneKey(scan.pmPhone);
  if (phone) signals.push(rows.filter((row) => customerPhoneKey(row.phone) === phone));
  if (scan.pmName.trim()) signals.push(rows.filter((row) => nameMatches(row, scan)));
  if (scan.pmAgency.trim()) signals.push(rows.filter((row) => agencyMatches(row, scan.pmAgency)));

  const hits = signals.filter((group) => group.length > 0);
  if (hits.length === 0) return { status: "none" };

  let narrowed = hits[0] ?? [];
  for (const group of hits.slice(1)) {
    narrowed = narrowed.filter((row) => group.some((other) => sameCustomer(row, other)));
  }
  if (narrowed.length === 1 && narrowed[0]) return { status: "matched", customer: narrowed[0] };

  const union: CustomerRecord[] = [];
  for (const group of hits) {
    for (const row of group) {
      if (!union.some((seen) => sameCustomer(seen, row))) union.push(row);
    }
  }
  if (narrowed.length === 0 && union.length === 1 && union[0]) return { status: "matched", customer: union[0] };
  return { status: "ambiguous", customers: narrowed.length > 1 ? narrowed : union };
}
