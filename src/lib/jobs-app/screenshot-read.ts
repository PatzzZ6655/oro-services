import { extractAustralianStreetAddress, jobPropertyAddress } from "@/lib/jobs-app/property-address";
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
/** Stable Flash-Lite. Gemini's docs route the retired gemini-2.5-flash id here. */
const fallbackModel = "gemini-3.5-flash-lite";
const geminiRoot = "https://generativelanguage.googleapis.com/v1beta/models";
const geminiUrl = `${geminiRoot}/${model}:generateContent`;
const retryWaitMs = 1_500;

const prompt = `You read screenshots of a property manager's maintenance work order (Australia). Extract ONLY what is visible; never invent data. Use empty string / empty array when something is not shown. Phone numbers: keep digits as shown. tenants = EVERY occupant/tenant/access contact shown (no maximum), each with name, one phone and one email, NOT the property manager. pm_* = the property manager / agent / agency that issued the work order. property_address = ONLY the job-site street address line (for example Unit 1/57 Summit Dr, Bulleen, VIC, 3105). Never include the payer or agency name, letterhead, or office address in property_address. job_description = short plain summary of the repair requested (max 400 chars). work_order_number = the PM's work order / job / reference number. Emoro/Emporo thank-you voucher codes (EMB-/EMP-) are not work order numbers. business_guess: 'emporo' if the work is plumbing/gas/drainage/hot water/taps/toilets/leaks; 'emoro' if it is general building maintenance/carpentry/doors/locks/painting/roof/fans/etc.; 'unclear' if you cannot tell.`;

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

function readAddressText(read: GeminiWorkOrder): string {
  return [
    read.property_address,
    read.job_description,
    read.pm_agency,
    read.pm_name,
    read.work_order_number,
    ...read.tenants.flatMap((row) => [row.name, row.phone, row.email]),
  ].join(" ");
}

function resolveJobAddress(rawAddress: string, agency: string, fallbackText: string): { site: string; fallback: boolean } {
  const filtered = jobPropertyAddress(rawAddress, { agency });
  if (filtered) return { site: filtered, fallback: false };
  const recovered = extractAustralianStreetAddress(rawAddress, agency)
    || extractAustralianStreetAddress(fallbackText, agency);
  const kept = recovered ? jobPropertyAddress(recovered, { agency }) : "";
  return kept ? { site: kept, fallback: true } : { site: "", fallback: false };
}

function logAddressRead(raw: string, address: string, fallback: boolean): void {
  console.info(`screenshot read address raw=${raw ? 1 : 0} rawLen=${raw.length} address=${address ? 1 : 0} addressLen=${address.length} fallback=${fallback ? 1 : 0}`);
}

export function applyScreenshotRead(input: { form: FormData; read: GeminiWorkOrder; rawText?: string }): ScreenshotRead {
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
  const resolved = resolveJobAddress(rawAddress, agency, [input.rawText ?? "", readAddressText(read)].join(" "));
  const address = normalisePropertyAddress(resolved.site);
  logAddressRead(read.property_address, address, resolved.fallback);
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

export async function readScreenshotsNative(form: FormData, fetchImpl: typeof fetch = fetch, env: object = process.env, waitMs = retryWaitMs): Promise<JobsResult<ScreenshotRead>> {
  const images = await readUpload(form, "images", NEW_JOB_MAX_IMAGES);
  if (!images.ok) return images;
  try {
    const asked = images.files.length === 0 ? { read: emptyRead(), rawText: "" } : await askGemini(images.files, fetchImpl, env, waitMs);
    if (!asked) return unreadable();
    return { status: 200, body: applyScreenshotRead({ form, read: asked.read, rawText: asked.rawText }) };
  } catch {
    return unreadable();
  }
}

type Attempt = { read: GeminiWorkOrder | null; rawText: string; status: number; geminiStatus: string; message: string };

function geminiError(payload: unknown): { status: string; message: string } {
  const error = payload && typeof payload === "object" ? (payload as { error?: { status?: unknown; message?: unknown } }).error : undefined;
  const status = typeof error?.status === "string" ? error.status.slice(0, 80) : "";
  const message = typeof error?.message === "string" ? error.message.replace(/\s+/g, " ").slice(0, 240) : "";
  return { status, message };
}

function logFailure(name: string, attempt: Attempt): void {
  console.error(`screenshot read failed model=${name} http=${attempt.status} gemini=${attempt.geminiStatus} message=${attempt.message}`);
}

async function askModel(name: string, files: { type: string; bytes: Uint8Array }[], fetchImpl: typeof fetch, key: string): Promise<Attempt> {
  try {
    const response = await fetchImpl(`${geminiRoot}/${name}:generateContent`, {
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
    if (!response.ok) {
      const error = geminiError(await response.json().catch(() => null));
      return { read: null, rawText: "", status: response.status, geminiStatus: error.status, message: error.message };
    }
    const rawText = geminiText(await response.json().catch(() => null));
    const read = parseGeminiWorkOrder(rawText);
    if (!read) return { read: null, rawText, status: response.status, geminiStatus: "", message: "unparseable JSON" };
    return { read, rawText, status: response.status, geminiStatus: "", message: "" };
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return { read: null, rawText: "", status: 0, geminiStatus: timedOut ? "TIMEOUT" : "FETCH", message: timedOut ? "timeout" : "request failed" };
  }
}

/** Confirms the fallback id is on the models list and can generateContent. */
async function listedFallback(fetchImpl: typeof fetch, key: string): Promise<string> {
  const wanted = `models/${fallbackModel}`;
  let pageToken = "";
  for (let page = 0; page < 5; page += 1) {
    const url = `${geminiRoot}?pageSize=100${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`;
    let response: Response;
    try {
      response = await fetchImpl(url, {
        headers: { "x-goog-api-key": key },
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      logFailure(fallbackModel, { read: null, rawText: "", status: 0, geminiStatus: "FETCH", message: "models list failed" });
      return "";
    }
    if (!response.ok) {
      const error = geminiError(await response.json().catch(() => null));
      logFailure(fallbackModel, { read: null, rawText: "", status: response.status, geminiStatus: error.status, message: error.message || "models list" });
      return "";
    }
    const json = (await response.json().catch(() => null)) as { models?: { name?: string; supportedGenerationMethods?: string[] }[]; nextPageToken?: string } | null;
    const found = (json?.models ?? []).find((row) => row.name === wanted && (row.supportedGenerationMethods ?? []).includes("generateContent"));
    if (found) return fallbackModel;
    pageToken = json?.nextPageToken ?? "";
    if (!pageToken) break;
  }
  logFailure(fallbackModel, { read: null, rawText: "", status: 0, geminiStatus: "NOT_FOUND", message: "not in models list" });
  return "";
}

async function askGemini(files: { type: string; bytes: Uint8Array }[], fetchImpl: typeof fetch, env: object, waitMs: number): Promise<{ read: GeminiWorkOrder; rawText: string } | null> {
  const key = ((env as { GEMINI_SMS_API_KEY?: string }).GEMINI_SMS_API_KEY ?? "").trim();
  if (!key) return null;
  const first = await askModel(model, files, fetchImpl, key);
  if (first.read) {
    console.info(`screenshot read succeeded model=${model}`);
    return { read: first.read, rawText: first.rawText };
  }
  logFailure(model, first);
  await new Promise((resolve) => setTimeout(resolve, waitMs));
  const second = await askModel(model, files, fetchImpl, key);
  if (second.read) {
    console.info(`screenshot read succeeded model=${model}`);
    return { read: second.read, rawText: second.rawText };
  }
  logFailure(model, second);
  const other = await listedFallback(fetchImpl, key);
  if (!other) return null;
  const third = await askModel(other, files, fetchImpl, key);
  if (third.read) {
    console.info(`screenshot read succeeded model=${other}`);
    return { read: third.read, rawText: third.rawText };
  }
  logFailure(other, third);
  return null;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export { prompt as screenshotPrompt, schema as screenshotSchema, geminiUrl as screenshotGeminiUrl, model as screenshotModel, fallbackModel as screenshotFallbackModel };
