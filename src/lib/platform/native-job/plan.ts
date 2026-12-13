import { firstName, notionSelectName } from "@/lib/jobs-app/contact-groups";
import { setupFromForm, setupReady, type NewJobSetup } from "@/lib/jobs-app/new-job-setup";
import { normalisePropertyAddress } from "@/lib/jobs-app/job-place";
import { readNewJobText, readTenantsField, tenantHasDetail, type JobTenant } from "@/lib/jobs-app/new-job-text";
import { isBusiness, type Business } from "@/lib/jobs-app/types";
import { cleanVoucherCode, type VoucherStatus } from "@/lib/jobs-app/voucher";
import { nativePathOpen, realSwitchOn } from "@/lib/platform/real-switch";
import { isTestJob } from "@/lib/platform/test-job";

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
  const desc = oneLine(input.description, 1500);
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

/** A typed agency with no PM name, email, or chosen client does not create a customer. The form already says that. */
export function shouldCreateCustomer(input: Pick<NativeNewJobInput, "pmName" | "pmEmail" | "customerId">): boolean {
  return Boolean(input.customerId || input.pmName || input.pmEmail.includes("@"));
}
