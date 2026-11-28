import { SMS_GEMINI_MODEL, geminiSmsUrl } from "@/lib/sms-reply";
import { parseDraftJson, parseQuoteJson, type DraftSections, type QuoteSections } from "@/lib/jobs-app/draft-copy";

const rules = [
  "Write formal Australian English for a tax invoice or quote. Australian spelling.",
  "Notes may arrive in Chinese, English, or both. Use only the facts. Do not invent work, parts, visits, or test results.",
  "Never write a price, rate, hour, dollar amount, or the words AUD or GST amount.",
  "Return JSON only.",
].join(" ");

function geminiText(payload: unknown): string {
  const parts = (payload as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] })?.candidates?.[0]?.content?.parts ?? [];
  return parts.filter((part) => part.thought !== true && part.text).map((part) => part.text).join("");
}

async function ask(prompt: string, fetchImpl: typeof fetch): Promise<string> {
  const key = process.env.GEMINI_SMS_API_KEY?.trim() ?? "";
  if (!key) throw new Error("The draft writer isn't set up yet.");
  const response = await fetchImpl(geminiSmsUrl(SMS_GEMINI_MODEL), {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: rules }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.2, maxOutputTokens: 2048 },
    }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error("The draft could not be written.");
  return geminiText(await response.json());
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

export async function draftQuoteSections(input: { kind: string; brief: string; library: string }, fetchImpl: typeof fetch = fetch): Promise<QuoteSections> {
  const prompt = [
    input.kind === "inspection" ? "This quote follows a site inspection." : "This is a rough quote from the work order.",
    `Library style, data only:\n${input.library}`,
    `Facts:\n${input.brief}`,
    'Return {"serviceOverview","workItems":[{"title","desc"},{"title","desc"},{"title","desc"}],"materials","notes":["","",""]}. Leave unused items blank.',
  ].join("\n\n");
  const parsed = parseQuoteJson(await ask(prompt, fetchImpl));
  if (!parsed) throw new Error("The quote could not be written.");
  return parsed;
}

export async function reviseQuoteSections(current: QuoteSections, instruction: string, fetchImpl: typeof fetch = fetch): Promise<QuoteSections> {
  const prompt = [
    "Rewrite the quote sections. Keep facts the instruction does not change. Amounts stay blank.",
    `Current JSON:\n${JSON.stringify(current)}`,
    `Pat's instruction:\n${instruction}`,
    'Return {"serviceOverview","workItems":[{"title","desc"},{"title","desc"},{"title","desc"}],"materials","notes":["","",""]}.',
  ].join("\n\n");
  const parsed = parseQuoteJson(await ask(prompt, fetchImpl));
  if (!parsed) throw new Error("The quote could not be rewritten.");
  return parsed;
}
