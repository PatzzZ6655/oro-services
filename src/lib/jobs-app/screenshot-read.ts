import { jobPropertyAddress } from "@/lib/jobs-app/property-address";
import { normalisePropertyAddress } from "@/lib/jobs-app/job-place";
import { screenshotReadFallback, tenantHasDetail, type JobTenant } from "@/lib/jobs-app/new-job-text";
import { NEW_JOB_MAX_IMAGES } from "@/lib/jobs-app/photos";
import { readUpload } from "@/lib/jobs-app/webhooks";
import type { JobsResult } from "@/lib/jobs-app/types";
import type { ScreenshotRead } from "@/lib/jobs-app/webhooks";
import { isBusiness } from "@/lib/jobs-app/types";
import { nativeNewJobEnabled } from "@/lib/platform/native-job/plan";
import { realSwitchOn } from "@/lib/platform/real-switch";

const model = "gemini-3.1-flash-lite";
const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

const prompt = `You read screenshots of a property manager's maintenance work order (Australia). Extract ONLY what is visible; never invent data. Use empty string / empty array when something is not shown. Phone numbers: keep digits as shown. tenants = EVERY occupant/tenant/access contact shown (no maximum), each with name, one phone and one email, NOT the property manager. pm_* = the property manager / agent / agency that issued the work order. job_description = short plain summary of the repair requested (max 400 chars). work_order_number = the PM's work order / job / reference number. Emoro/Emporo thank-you voucher codes (EMB-/EMP-) are not work order numbers. business_guess: 'emporo' if the work is plumbing/gas/drainage/hot water/taps/toilets/leaks; 'emoro' if it is general building maintenance/carpentry/doors/locks/painting/roof/fans/etc.; 'unclear' if you cannot tell.`;

const schema = {
  type: "OBJECT",
  properties: {
    tenants: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: { name: { type: "STRING" }, phone: { type: "STRING" }, email: { type: "STRING" } },
        required: ["name", "phone", "email"],
      },
    },
    property_address: { type: "STRING" },
    pm_name: { type: "STRING" },
    pm_agency: { type: "STRING" },
    pm_email: { type: "STRING" },
    pm_phone: { type: "STRING" },
    work_order_number: { type: "STRING" },
    job_description: { type: "STRING" },
    business_guess: { type: "STRING", enum: ["emoro", "emporo", "unclear"] },
  },
  required: ["tenants", "property_address", "pm_name", "pm_agency", "pm_email", "pm_phone", "work_order_number", "job_description", "business_guess"],
} as const;

export type GeminiWorkOrder = {
  tenants: JobTenant[];
  property_address: string;
  pm_name: string;
  pm_agency: string;
  pm_email: string;
  pm_phone: string;
  work_order_number: string;
  job_description: string;
  business_guess: "emoro" | "emporo" | "unclear";
};

export function nativeScreenshotReadEnabled(env: object = process.env): boolean {
  return nativeNewJobEnabled(env) && realSwitchOn(env, "newJob");
}

/** Make's text clean: quotes, tabs, returns, newlines, and backslashes. */
export function cleanScreenshotText(value: string): string {
  return value.replaceAll('"', "\u201d").replaceAll("\t", " ").replaceAll("\r", "").replaceAll("\n", " ").replaceAll("\\", "/");
}

function emptyRead(): GeminiWorkOrder {
  return {
    tenants: [],
    property_address: "",
    pm_name: "",
    pm_agency: "",
    pm_email: "",
    pm_phone: "",
    work_order_number: "",
    job_description: "",
    business_guess: "unclear",
  };
}

function asText(value: unknown): string {
  return cleanScreenshotText(typeof value === "string" ? value : "");
}

export function parseGeminiWorkOrder(text: string): GeminiWorkOrder | null {
  try {
    const json = JSON.parse(text) as Record<string, unknown>;
    const tenants = Array.isArray(json.tenants) ? json.tenants.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const row = item as Record<string, unknown>;
      return [{ name: asText(row.name), phone: asText(row.phone), email: asText(row.email) }];
    }) : [];
    const guess = asText(json.business_guess);
    return {
      tenants,
      property_address: asText(json.property_address),
      pm_name: asText(json.pm_name),
      pm_agency: asText(json.pm_agency),
      pm_email: asText(json.pm_email),
      pm_phone: asText(json.pm_phone),
      work_order_number: asText(json.work_order_number),
      job_description: asText(json.job_description),
      business_guess: guess === "emoro" || guess === "emporo" || guess === "unclear" ? guess : "unclear",
    };
  } catch {
    return null;
  }
}

function formText(form: FormData, key: string): string {
  const value = form.get(key);
  return typeof value === "string" ? value.trim() : "";
}

function voucherShape(value: string): boolean {
  const compact = value.trim().toUpperCase().replace(/\s+/g, "");
  return compact.length === 10 && (compact.startsWith("EMB-") || compact.startsWith("EMP-"));
}

function tidyVoucher(value: string): string {
  return value.replaceAll('"', "").replaceAll("\\", "").trim().toUpperCase();
}

function slot(typed: JobTenant, read: JobTenant | undefined): JobTenant {
  return tenantHasDetail(typed) ? typed : (read ?? { name: "", phone: "", email: "" });
}

export function applyScreenshotRead(input: { form: FormData; read: GeminiWorkOrder }): ScreenshotRead {
  const read = input.read;
  const typedBusiness = formText(input.form, "business");
  const business = isBusiness(typedBusiness) ? typedBusiness : read.business_guess;
  const first: JobTenant = { name: formText(input.form, "tenantName"), phone: formText(input.form, "phone"), email: formText(input.form, "email") };
  const second: JobTenant = { name: formText(input.form, "tenant2Name"), phone: formText(input.form, "phone2"), email: formText(input.form, "email2") };
  const tenants = [
    slot(first, read.tenants[0]),
    slot(second, read.tenants[1]),
    ...read.tenants.slice(2, 8),
  ].filter(tenantHasDetail).slice(0, 8);
  const typedAddress = formText(input.form, "address");
  const rawAddress = typedAddress || read.property_address;
  const agency = read.pm_agency;
  const address = normalisePropertyAddress(jobPropertyAddress(rawAddress, { agency }));
  const typedDescription = formText(input.form, "description");
  const description = (typedDescription || read.job_description).slice(0, typedDescription ? 1500 : 400);
  const typedOrder = formText(input.form, "workOrderNumber");
  const orderSource = typedOrder || read.work_order_number;
  const typedVoucher = formText(input.form, "voucher");
  const voucher = tidyVoucher(typedVoucher || (voucherShape(orderSource) ? orderSource : ""));
  const workOrderNumber = !orderSource || voucherShape(orderSource) || (voucher && orderSource.trim().toUpperCase() === voucher) ? "" : orderSource.trim();
  const lead = tenants[0];
  const next = tenants[1];
  return {
    ok: true,
    mode: "readScreenshots",
    business,
    businessGuess: read.business_guess,
    tenantName: lead?.name ?? "",
    phone: lead?.phone ?? "",
    email: lead?.email ?? "",
    address,
    description,
    workOrderNumber,
    voucher,
    tenant2Name: next?.name ?? "",
    phone2: next?.phone ?? "",
    email2: next?.email ?? "",
    pmName: read.pm_name,
    pmAgency: agency,
    pmEmail: read.pm_email,
    pmPhone: read.pm_phone,
    tenants,
    officeHint: address ? "" : rawAddress,
  };
}

function geminiText(payload: unknown): string {
  const parts = (payload as { candidates?: { content?: { parts?: { text?: string }[] } }[] })?.candidates?.[0]?.content?.parts ?? [];
  return parts[0]?.text ?? "";
}

function unreadable(): JobsResult<ScreenshotRead> {
  return { status: 502, body: { ok: false, error: "unreadable", message: screenshotReadFallback } };
}

export async function readScreenshotsNative(form: FormData, fetchImpl: typeof fetch = fetch, env: object = process.env): Promise<JobsResult<ScreenshotRead>> {
  const images = await readUpload(form, "images", NEW_JOB_MAX_IMAGES);
  if (!images.ok) return images;
  try {
    const read = images.files.length === 0 ? emptyRead() : await askGemini(images.files, fetchImpl, env);
    if (!read) return unreadable();
    return { status: 200, body: applyScreenshotRead({ form, read }) };
  } catch {
    return unreadable();
  }
}

async function askGemini(files: { type: string; bytes: Uint8Array }[], fetchImpl: typeof fetch, env: object): Promise<GeminiWorkOrder | null> {
  const key = ((env as { GEMINI_SMS_API_KEY?: string }).GEMINI_SMS_API_KEY ?? "").trim();
  if (!key) return null;
  const response = await fetchImpl(geminiUrl, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      contents: [{
        parts: [
          { text: prompt },
          ...files.slice(0, 4).map((file) => ({
            inline_data: { mime_type: file.type || "image/jpeg", data: bytesToBase64(file.bytes) },
          })),
        ],
      }],
      generationConfig: { temperature: 0, responseMimeType: "application/json", responseSchema: schema },
    }),
    signal: AbortSignal.timeout(45_000),
  });
  if (!response.ok) return null;
  return parseGeminiWorkOrder(geminiText(await response.json()));
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export { prompt as screenshotPrompt, schema as screenshotSchema, geminiUrl as screenshotGeminiUrl };
