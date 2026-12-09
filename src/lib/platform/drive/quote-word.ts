import { quoteMoneyFields } from "@/lib/platform/billing/money";
import { nativePathOpen, realSwitchOn } from "@/lib/platform/real-switch";
import { isTestJob } from "@/lib/platform/test-job";

/** Off unless the env is exactly 1. The test phone is checked separately. */
export function nativeQuoteWordEnabled(env: object = process.env): boolean {
  return (env as { PLATFORM_NATIVE_QUOTE_WORD?: string }).PLATFORM_NATIVE_QUOTE_WORD === "1";
}

/** The flag is on and one phone is the test mobile. Real jobs stay on Make. */
export function nativeQuoteWordAllowed(env: object, phones: readonly string[]): boolean {
  return nativePathOpen({ enabled: nativeQuoteWordEnabled(env), testJob: phones.some((phone) => isTestJob(phone)), real: realSwitchOn(env, "quoteWord") });
}

/** These two documents are never copied, renamed, or edited. */
const protectedQuoteIds = new Set(["EMB_Q_0064", "TEST_Q_S002"]);

export function quoteWordBlocked(quoteId: string): boolean {
  return protectedQuoteIds.has(quoteId.trim());
}

/**
 * Make's quote templates. The files are copied. They are not edited.
 * Emoro one price: Emoro Quotation OnePrice_StagedPayment.
 * Emoro two options: Emoro Quotation TwoOptions.
 * Emporo one price: Emporo Quotation_OnePrice_StagedPayment.
 * Emporo two options: Emporo Quotation_TwoOptions.
 */
export const quoteWordTemplate = {
  emoro: {
    one: "17B86y4tCIlbbn2yrm0gqBqKIdG3_STvMl7DTzUkG9r4",
    two: "1BpkRdTTVJcEyCf9abIx5MsXs5rWgDwgsrVSMw5eigZk",
  },
  emporo: {
    one: "1yX3NgyEj3qyjCLt57aWy6m_f3GSLPqDiKXn4Il79J8s",
    two: "1RiOLhA7cMzUgzNs1E9iZ6z0HJHktV6C8Hs-YLbbOHts",
  },
} as const;

/** Make's Draft folders. The copy is created here. The folders are not moved. */
export const quoteWordFolder = {
  emoro: "1cCdRxVkCmB_-enxMmZcv1sbHTUUHPtjJ",
  emporo: "1SRIAcX52ejyzWktOPONCzWr25PMWcD3f",
} as const;

export function quoteWordFileName(business: "emoro" | "emporo", quoteId: string, address: string, issueDate: string): string {
  const brand = business === "emoro" ? "Emoro Building" : "Emporo Plumbing";
  const safe = (value: string) => value.replace(/[\\/]/g, " ").replace(/\s+/g, " ").trim();
  return `${safe(quoteId)}_${safe(address)}_${safe(issueDate)}_${brand}`;
}

function amountText(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "";
  return String(value);
}

function incText(ex: number | null | undefined): string {
  if (typeof ex !== "number" || !Number.isFinite(ex)) return "";
  const money = quoteMoneyFields(String(ex));
  if (!money) return "";
  const inc = Number(money.inc.replace(/,/g, ""));
  return Number.isFinite(inc) ? String(inc) : "";
}

/** The same eight replacements Make writes. The token `stimated_total` is kept as Make spells it. */
export function quoteWordReplacements(input: {
  customer: string;
  address: string;
  quoteId: string;
  issueDate: string;
  validUntil: string;
  quotedAmount?: number | null;
}): { oldText: string; newText: string }[] {
  return [
    { oldText: "customer_name", newText: input.customer },
    { oldText: "property_address", newText: input.address },
    { oldText: "quote_number", newText: input.quoteId },
    { oldText: "issue_date", newText: input.issueDate },
    { oldText: "valid_until", newText: input.validUntil },
    { oldText: "variation_threshold", newText: "" },
    { oldText: "stimated_total", newText: amountText(input.quotedAmount) },
    { oldText: "Amount_estimate", newText: incText(input.quotedAmount) },
  ];
}

const templateIds = new Set<string>([
  quoteWordTemplate.emoro.one,
  quoteWordTemplate.emoro.two,
  quoteWordTemplate.emporo.one,
  quoteWordTemplate.emporo.two,
]);

/** Copies one template into the Draft folder. The original file is not updated. */
export async function copyQuoteWord(input: {
  token: string;
  business: "emoro" | "emporo";
  pricing: "one" | "two";
  name: string;
  fetchImpl: typeof fetch;
}): Promise<{ id: string; name: string }> {
  const templateId = quoteWordTemplate[input.business][input.pricing];
  const response = await input.fetchImpl(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(templateId)}/copy?supportsAllDrives=true&fields=id,name`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json" },
      body: JSON.stringify({ name: input.name, parents: [quoteWordFolder[input.business]] }),
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!response.ok) throw new Error("The quote template was not copied.");
  const saved = (await response.json()) as { id?: unknown; name?: unknown };
  if (typeof saved.id !== "string" || !saved.id || saved.id === templateId || templateIds.has(saved.id)) {
    throw new Error("The quote template was not copied.");
  }
  return { id: saved.id, name: typeof saved.name === "string" ? saved.name : input.name };
}

/** Writes Make's header tokens on the copy. A template file id is refused. */
export async function writeQuoteWordTokens(input: {
  token: string;
  docId: string;
  replacements: readonly { oldText: string; newText: string }[];
  fetchImpl: typeof fetch;
}): Promise<void> {
  if (templateIds.has(input.docId)) throw new Error("The quote template was not copied.");
  const requests = input.replacements.map((pair) => ({
    replaceAllText: { containsText: { text: pair.oldText, matchCase: true }, replaceText: pair.newText },
  }));
  const response = await input.fetchImpl(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(input.docId)}:batchUpdate`, {
    method: "POST",
    headers: { authorization: `Bearer ${input.token}`, "content-type": "application/json" },
    body: JSON.stringify({ requests }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error("The quote wording could not be written.");
}
