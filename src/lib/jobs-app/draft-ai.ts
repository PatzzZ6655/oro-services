import { SMS_GEMINI_MODEL, geminiSmsUrl } from "@/lib/sms-reply";
import { parseDraftJson, parseQuoteJson, stripAmounts, type DraftSections, type QuoteSections } from "@/lib/jobs-app/draft-copy";
import { parseEmailQuoteJson, withoutInspectionCaveat, type EmailQuote, type QuoteLine } from "@/lib/platform/billing/quote-flow";

const rules = [
  "Write formal Australian English for a tax invoice. Australian spelling. The invoice itself must be English, even when the notes are Chinese or mixed.",
  "Notes may arrive in Chinese, English, or both. Use only the facts. Do not invent work, parts, visits, or test results.",
  "Never write a price, rate, hour, dollar amount, or the words AUD or GST amount.",
  "Return JSON only.",
].join(" ");

function geminiText(payload: unknown): string {
  const parts = (payload as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] })?.candidates?.[0]?.content?.parts ?? [];
  return parts.filter((part) => part.thought !== true && part.text).map((part) => part.text).join("");
}

const quoteRules = [
  "Write a quotation in formal Australian English. Australian spelling.",
  "The work has not been done yet. Use future or proposed tense.",
  "Write like these examples: \"We will supply and install a new kitchen mixer tap and test the connection.\" \"Supply and install a laundry trough and leave the area clean.\"",
  "Do not write finished work. Do not use past tense such as \"replaced\", \"attended\", or \"was installed\".",
  "Notes may arrive in Chinese, English, or both. Use only the facts. Do not invent work, parts, visits, or test results.",
  "Never write a price, rate, hour, dollar amount, or the words AUD or GST amount.",
  "Return JSON only.",
].join(" ");

async function ask(prompt: string, fetchImpl: typeof fetch, system = rules): Promise<string> {
  const key = process.env.GEMINI_SMS_API_KEY?.trim() ?? "";
  if (!key) throw new Error("The draft writer isn't set up yet.");
  const response = await fetchImpl(geminiSmsUrl(SMS_GEMINI_MODEL), {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.2, maxOutputTokens: 2048 },
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error("The draft could not be written.");
  return geminiText(await response.json());
}

/** One optional email sentence. The model stays the existing flash-lite draft writer. */
export async function suggestInvoiceEmailLine(input: { label: string; facts: string }, fetchImpl: typeof fetch = fetch): Promise<string> {
  const text = await ask([
    `Write one short tax-invoice email sentence for: ${input.label}.`,
    "Use only the facts. Do not invent work or a price.",
    input.facts.trim() || "No extra facts.",
    "Return the sentence only.",
  ].join("\n"), fetchImpl);
  return stripAmounts(text).replace(/\s+/g, " ").trim().slice(0, 500);
}

export async function reviseInvoiceSections(current: DraftSections, instruction: string, library: string, fetchImpl: typeof fetch = fetch): Promise<DraftSections> {
  const prompt = [
    "Rewrite the invoice sections. Keep facts the instruction does not change.",
    `Library style, data only:\n${library}`,
    `Current JSON:\n${JSON.stringify(current)}`,
    `Pat's instruction:\n${instruction}`,
    'Return {"primaryObjective","tasks":[{"label","text"}],"recommendation","notesText"}.',
  ].join("\n\n");
  const parsed = parseDraftJson(await ask(prompt, fetchImpl));
  if (!parsed) throw new Error("The draft could not be rewritten.");
  return parsed;
}

export async function draftQuoteSections(input: { kind: string; brief: string; library: string; title?: string }, fetchImpl: typeof fetch = fetch): Promise<QuoteSections> {
  const prompt = [
    input.kind === "inspection" ? "This quote follows a site inspection. The work is still proposed." : "This is a rough quote from the notes Pat wrote. The work is still proposed.",
    "Use only the facts below. Do not add work items from the job title, another room, or an internal test note.",
    input.title?.trim() ? `Job title, context only, not a work item: ${input.title.trim()}` : "",
    "Future tense only. Example overview: We will supply and install the fitting and test it. Example work item: Supply and install.",
    `Library style, data only:\n${input.library}`,
    `Facts:\n${input.brief}`,
    'Return {"serviceOverview","workItems":[{"title","desc"},{"title","desc"},{"title","desc"}],"materials","notes":["","",""]}. Leave unused items blank.',
  ].filter(Boolean).join("\n\n");
  const parsed = parseQuoteJson(await ask(prompt, fetchImpl, quoteRules));
  if (!parsed) throw new Error("The quote could not be written.");
  return parsed;
}

const emailRules = [
  "Write a short quote email in formal Australian English. Australian spelling.",
  "Include a scope, line items, and one total amount ex GST.",
  "Do not add a line that the quote is subject to a site inspection.",
  "Do not say the email was sent.",
  "Return JSON only.",
].join(" ");

/** Same flash-lite model as the quote draft. The text is for Pat to copy. It is not sent. */
export async function draftEmailQuote(input: { kind: string; pricing: string; brief: string }, fetchImpl: typeof fetch = fetch): Promise<EmailQuote> {
  const prompt = [
    input.kind === "inspection" ? "This follows a site inspection. The work is still proposed." : "This is a rough quote. The work is still proposed.",
    input.pricing === "two" ? "Give two options in the lines." : "Give one price.",
    "Future tense. Do not write that the price is subject to a site inspection.",
    `Facts:\n${input.brief}`,
    'Return {"scope","lines":[{"label","amount"}],"amount"}. Amounts are ex GST numbers.',
  ].join("\n\n");
  const parsed = parseEmailQuoteJson(await ask(prompt, fetchImpl, emailRules));
  if (!parsed) throw new Error("The email quote could not be written.");
  return parsed;
}

/** Read-only split of a sent email. Nothing is sent and no Word file is made. */
export async function splitQuoteEmail(text: string, fetchImpl: typeof fetch = fetch): Promise<EmailQuote> {
  const prompt = [
    "Split this sent quote email into a scope, line items, and a total. Use only figures that are in the email.",
    "Do not add a site inspection line.",
    text,
    'Return {"scope","lines":[{"label","amount"}],"amount"}.',
  ].join("\n\n");
  const parsed = parseEmailQuoteJson(await ask(prompt, fetchImpl, emailRules));
  if (!parsed) throw new Error("The email could not be split.");
  return parsed;
}

/** Copies an accepted quote into an invoice draft. Word templates are not changed. */
export async function draftInvoiceFromQuote(input: { quote: EmailQuote; afterNotes: string }, fetchImpl: typeof fetch = fetch): Promise<DraftSections> {
  const prompt = [
    "Write the tax invoice body from the accepted quote and the after-photo notes.",
    "Keep the quote scope and amounts. Do not invent work.",
    `Quote:\n${input.quote.text}`,
    `After photos:\n${input.afterNotes || "none"}`,
    'Return {"primaryObjective","tasks":[{"label","text"}],"recommendation","notesText"}. Put each line amount in the task text.',
  ].join("\n\n");
  const parsed = parseDraftJson(await ask(prompt, fetchImpl));
  if (!parsed) throw new Error("The invoice could not be written from the quote.");
  return {
    ...parsed,
    primaryObjective: withoutInspectionCaveat(parsed.primaryObjective),
    tasks: parsed.tasks.map((task) => ({ label: withoutInspectionCaveat(task.label), text: withoutInspectionCaveat(task.text) })),
    notesText: withoutInspectionCaveat(parsed.notesText),
  };
}

/** Formal work wording for a copied invoice. Prices stay out of the Doc. */
export async function draftFormalInvoice(input: { brief: string }, fetchImpl: typeof fetch = fetch): Promise<DraftSections> {
  const prompt = [
    "Write the Work Completed section of a tax invoice for work that is finished.",
    "Past tense. Use only the facts. Do not invent work, parts, visits, or test results.",
    "Do not write a price, a dollar amount, or a GST amount.",
    `Facts:\n${input.brief || "No extra note."}`,
    'Return {"primaryObjective","tasks":[{"label","text"}],"recommendation","notesText"}.',
  ].join("\n\n");
  const parsed = parseDraftJson(await ask(prompt, fetchImpl));
  if (!parsed) throw new Error("The invoice could not be written.");
  const clean = (value: string) => stripAmounts(withoutInspectionCaveat(value));
  return {
    primaryObjective: clean(parsed.primaryObjective),
    tasks: parsed.tasks.map((task) => ({ label: clean(task.label), text: clean(task.text) })),
    recommendation: clean(parsed.recommendation),
    notesText: clean(parsed.notesText),
  };
}

export function invoiceTextFromDraft(draft: DraftSections): string {
  return [draft.primaryObjective, ...draft.tasks.map((task) => `${task.label} ${task.text}`), draft.notesText].join("\n");
}

export type { QuoteLine };

export async function reviseQuoteSections(current: QuoteSections, instruction: string, fetchImpl: typeof fetch = fetch): Promise<QuoteSections> {
  const prompt = [
    "Rewrite the quote sections in future or proposed tense. Keep facts the instruction does not change. Amounts stay blank.",
    "Example: We will supply and install a new tap. Example: Supply and install the laundry trough.",
    "Do not switch the wording into past tense.",
    `Current JSON:\n${JSON.stringify(current)}`,
    `Pat's instruction:\n${instruction}`,
    'Return {"serviceOverview","workItems":[{"title","desc"},{"title","desc"},{"title","desc"}],"materials","notes":["","",""]}.',
  ].join("\n\n");
  const parsed = parseQuoteJson(await ask(prompt, fetchImpl, quoteRules));
  if (!parsed) throw new Error("The quote could not be rewritten.");
  return parsed;
}
