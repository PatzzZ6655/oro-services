import { isTestJob } from "@/lib/platform/test-job";

/** Off unless the env is exactly 1. */
export function nativeAftercareEnabled(env: object = process.env): boolean {
  return (env as { PLATFORM_NATIVE_AFTERCARE?: string }).PLATFORM_NATIVE_AFTERCARE === "1";
}

/** The flag is on and one phone is the test mobile. Real jobs stay on Make. */
export function nativeAftercareAllowed(env: object, phones: readonly string[]): boolean {
  return nativeAftercareEnabled(env) && phones.some((phone) => isTestJob(phone));
}

/** Make's member aftercare quote. The file is copied. It is not edited. */
export const aftercareTemplateId = "1enXK1QrdjYCHynGFSOhUmuL_EgAyF-G45jLhaJ1ZiRs";

/** Building / Docs / Warrenty / Emoro Draft. The folder is not moved. */
export const aftercareDraftFolder = "1-Tz7PR9rTmBstFfAUQEleh4c7MtERm7P";

const protectedQuoteIds = new Set(["EMB_Q_0064", "TEST_Q_S002"]);

export function aftercareQuoteBlocked(quoteId: string): boolean {
  return protectedQuoteIds.has(quoteId.trim());
}

/** Make's file name for the aftercare quote copy. */
export function aftercareFileName(quoteId: string, address: string, issueDate: string): string {
  const safe = (value: string) => value.replace(/[\\/]/g, " ").replace(/\s+/g, " ").trim();
  return `${safe(quoteId)}_${safe(address)}_${safe(issueDate)}_Emoro Building`;
}

/** The four replacements on the Aftercare member template. */
export function aftercareReplacements(input: { customer: string; address: string; quoteId: string; issueDate: string }): { oldText: string; newText: string }[] {
  return [
    { oldText: "client_name", newText: input.customer },
    { oldText: "property_address", newText: input.address },
    { oldText: "quote_number", newText: input.quoteId },
    { oldText: "quote_date", newText: input.issueDate },
  ];
}

/** Copies the member template into Emoro Draft. The original file is not updated. */
export async function copyAftercareQuote(input: {
  token: string;
  name: string;
  fetchImpl: typeof fetch;
}): Promise<{ id: string; name: string }> {
  const response = await input.fetchImpl(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(aftercareTemplateId)}/copy?supportsAllDrives=true&fields=id,name`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json" },
      body: JSON.stringify({ name: input.name, parents: [aftercareDraftFolder] }),
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!response.ok) throw new Error("The aftercare template was not copied.");
  const saved = (await response.json()) as { id?: unknown; name?: unknown };
  if (typeof saved.id !== "string" || !saved.id || saved.id === aftercareTemplateId) throw new Error("The aftercare template was not copied.");
  return { id: saved.id, name: typeof saved.name === "string" ? saved.name : input.name };
}

/** Writes the four header tokens on the copy. The template file is refused. */
export async function writeAftercareTokens(input: {
  token: string;
  docId: string;
  replacements: readonly { oldText: string; newText: string }[];
  fetchImpl: typeof fetch;
}): Promise<void> {
  if (input.docId === aftercareTemplateId) throw new Error("The aftercare template was not copied.");
  const requests = input.replacements.map((pair) => ({
    replaceAllText: { containsText: { text: pair.oldText, matchCase: true }, replaceText: pair.newText },
  }));
  const response = await input.fetchImpl(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(input.docId)}:batchUpdate`, {
    method: "POST",
    headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json" },
    body: JSON.stringify({ requests }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error("The aftercare wording could not be written.");
}
