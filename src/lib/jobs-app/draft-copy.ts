import type { InvoiceTask } from "@/lib/jobs-app/invoice";
import type { PhotoFact } from "@/lib/jobs-app/photo-facts";
import type { ClauseExample, WordingExample } from "@/lib/jobs-app/wording-library";

export type DraftSections = {
  primaryObjective: string;
  tasks: InvoiceTask[];
  recommendation: string;
  notesText: string;
};

export type QuoteSections = {
  serviceOverview: string;
  workItems: { title: string; desc: string }[];
  materials: string;
  notes: string[];
};

const money = /(?:\$|AUD)\s?\d[\d,]*(?:\.\d+)?/gi;

export function stripAmounts(value: string): string {
  return value.replace(money, "").replace(/[ \t]{2,}/g, " ").trim();
}

export function attachPhotoFacts(tasks: InvoiceTask[], facts: readonly PhotoFact[]): InvoiceTask[] {
  const next = tasks.map((task) => ({ label: stripAmounts(task.label), text: stripAmounts(task.text) }));
  for (const fact of facts) {
    if (next.some((task) => task.label === fact.label || task.text.includes(fact.label))) continue;
    next.push({ label: fact.label, text: stripAmounts(fact.text) });
  }
  return next.filter((task) => task.label || task.text).slice(0, 12);
}

const suggestionStopwords = new Set([
  "after",
  "all",
  "and",
  "any",
  "are",
  "been",
  "before",
  "for",
  "from",
  "have",
  "job",
  "new",
  "not",
  "only",
  "our",
  "per",
  "prior",
  "repair",
  "repairs",
  "required",
  "shall",
  "site",
  "that",
  "the",
  "their",
  "them",
  "they",
  "this",
  "upon",
  "use",
  "was",
  "were",
  "will",
  "with",
  "work",
  "works",
  "you",
  "your",
]);

/** Gas, roof, and deck clauses stay out unless the job itself is about that work. */
const suggestionTopicGates: { pattern: RegExp }[] = [
  { pattern: /\bgas\b|\bgasfit/i },
  { pattern: /\broofs?\b|\broofing\b|\bgutters?\b|\brainfall\b/i },
  { pattern: /\bdecks?\b|\bdecking\b|\bcoating\b/i },
];

function words(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 3 && !suggestionStopwords.has(word));
}

function offTopic(context: string, clause: Pick<ClauseExample, "title" | "when" | "text">): boolean {
  const clauseText = `${clause.title} ${clause.when} ${clause.text}`;
  return suggestionTopicGates.some((topic) => topic.pattern.test(clauseText) && !topic.pattern.test(context));
}

export function clauseRelevance(context: string, clause: Pick<ClauseExample, "title" | "when" | "text">): number {
  const haystack = new Set(words(context));
  if (haystack.size === 0) return 0;
  const focus = new Set(words(`${clause.title} ${clause.when}`));
  let score = 0;
  const seen = new Set<string>();
  for (const word of words(`${clause.title} ${clause.when} ${clause.text}`)) {
    if (seen.has(word) || !haystack.has(word)) continue;
    seen.add(word);
    const weight = word.length >= 6 ? 2 : 1;
    score += focus.has(word) ? weight + 2 : weight;
  }
  return score;
}

export function cleanQuoteProse(text: string): string {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !/^[:\-–—.]+$/.test(line) && !/^[^:\n]{0,80}:\s*$/.test(line));
  return lines
    .join("\n")
    .replace(/Supply of\s+as required\.?/gi, "")
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => !/exceeding\s+\$\s*(?!\d)/i.test(sentence))
    .join(" ")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function presentSuggestion(text: string, fills: Record<string, string> = {}): string {
  const filled = text.replace(/\[([^[\]]+)\]/g, (whole, label: string) => {
    const value = fills[label.trim().toLowerCase()];
    return value ? value : whole;
  });
  if (/\[[^[\]]+\]/.test(filled)) return "";
  return stripAmounts(filled).replace(/[ \t]{2,}/g, " ").trim();
}

export function suggestAdditions(
  current: string,
  clauses: readonly ClauseExample[],
  context = "",
  options: { minScore?: number; fills?: Record<string, string> } = {},
): string[] {
  const haystack = current.toLowerCase();
  const minScore = options.minScore ?? 0;
  const ranked = clauses
    .map((clause, index) => {
      const text = stripAmounts(clause.text);
      if (!text || offTopic(`${current}\n${context}`, clause)) return null;
      const probe = text.slice(0, 48).toLowerCase();
      if (haystack.includes(probe)) return null;
      const score = clauseRelevance(context, { ...clause, text });
      if (score < minScore) return null;
      const shown = options.fills ? presentSuggestion(text, options.fills) : text;
      if (!shown) return null;
      return { text: shown, index, score };
    })
    .filter((item): item is { text: string; index: number; score: number } => item !== null)
    .sort((left, right) => right.score - left.score || left.index - right.index);
  return ranked.slice(0, 8).map((item) => item.text);
}

export function suggestionFills(input: { agency?: string; tenant?: string; address?: string }): Record<string, string> {
  const address = (input.address ?? "").replace(/\s+/g, " ").trim();
  const name = ((input.agency ?? "").trim() || (input.tenant ?? "").trim()).replace(/\s+/g, " ").trim();
  const fills: Record<string, string> = {};
  if (address) {
    fills.address = address;
    fills.property = address;
    fills["property address"] = address;
  }
  if (name) {
    fills.customer = name;
    fills.client = name;
    fills.name = name;
    fills.agency = name;
  }
  return fills;
}

export function appendQuoteNote(notes: readonly string[], addition: string): string[] {
  const next = notes.slice(0, 3);
  while (next.length < 3) next.push("");
  const text = stripAmounts(addition).trim();
  if (!text) return next;
  const probe = text.slice(0, 48).toLowerCase();
  if (next.some((note) => note.toLowerCase().includes(probe))) return next;
  const empty = next.findIndex((note) => note.trim() === "");
  if (empty >= 0) next[empty] = text;
  else next[2] = `${next[2].trim()}\n${text}`;
  return next;
}

export function libraryPrompt(examples: readonly WordingExample[], clauses: readonly ClauseExample[]): string {
  const samples = examples
    .slice(0, 4)
    .map((row) => `Example ${row.invoiceNo}: ${row.objective} ${row.tasks}`.trim())
    .filter(Boolean);
  const lines = clauses.slice(0, 12).map((row) => row.text);
  return [...samples, ...lines].join("\n").slice(0, 6000);
}

export function parseDraftJson(raw: string): DraftSections | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const row = parsed as { primaryObjective?: unknown; tasks?: unknown; recommendation?: unknown; notesText?: unknown };
  const tasks = Array.isArray(row.tasks)
    ? row.tasks
        .map((item) => {
          if (!item || typeof item !== "object") return null;
          const task = item as { label?: unknown; text?: unknown };
          return {
            label: typeof task.label === "string" ? stripAmounts(task.label).slice(0, 80) : "",
            text: typeof task.text === "string" ? stripAmounts(task.text).slice(0, 2000) : "",
          };
        })
        .filter((item): item is InvoiceTask => item !== null)
        .slice(0, 12)
    : [];
  return {
    primaryObjective: typeof row.primaryObjective === "string" ? stripAmounts(row.primaryObjective).slice(0, 2000) : "",
    tasks,
    recommendation: typeof row.recommendation === "string" ? stripAmounts(row.recommendation).slice(0, 2000) : "",
    notesText: typeof row.notesText === "string" ? stripAmounts(row.notesText).slice(0, 4000) : "",
  };
}

export function parseQuoteJson(raw: string): QuoteSections | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const row = parsed as { serviceOverview?: unknown; workItems?: unknown; materials?: unknown; notes?: unknown };
  const workItems = Array.isArray(row.workItems)
    ? row.workItems.slice(0, 3).map((item) => {
        const task = item && typeof item === "object" ? (item as { title?: unknown; desc?: unknown }) : {};
        return {
          title: typeof task.title === "string" ? stripAmounts(task.title).slice(0, 120) : "",
          desc: typeof task.desc === "string" ? stripAmounts(task.desc).slice(0, 800) : "",
        };
      })
    : [];
  while (workItems.length < 3) workItems.push({ title: "", desc: "" });
  const notes = Array.isArray(row.notes)
    ? row.notes.filter((item): item is string => typeof item === "string").map((item) => stripAmounts(item).slice(0, 500)).slice(0, 3)
    : [];
  while (notes.length < 3) notes.push("");
  return {
    serviceOverview: typeof row.serviceOverview === "string" ? stripAmounts(row.serviceOverview).slice(0, 2000) : "",
    workItems,
    materials: typeof row.materials === "string" ? stripAmounts(row.materials).slice(0, 800) : "",
    notes,
  };
}

export const quotePlaceholderKeys = [
  "service_overview",
  "work_item_1_title",
  "work_item_1_desc",
  "work_item_2_title",
  "work_item_2_desc",
  "work_item_3_title",
  "work_item_3_desc",
  "main_materials",
  "job_specific_note_1",
  "job_specific_note_2",
  "job_specific_note_3",
] as const;

export type QuoteTextRequest = { replaceAllText: { containsText: { text: string; matchCase: boolean }; replaceText: string } };

function quoteTextRequest(text: string, replaceText: string): QuoteTextRequest {
  return { replaceAllText: { containsText: { text, matchCase: true }, replaceText } };
}

/** Scope wording loses invented prices. A Total or Option line keeps the figure Pat typed. */
export function quotePlaceholderText(raw: string): string {
  const prices: string[] = [];
  const rest: string[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (/^(Total:|Option [AB]:)/i.test(trimmed) && /\$\s*\d/.test(trimmed)) prices.push(trimmed);
    else rest.push(line);
  }
  const cleaned = cleanQuoteProse(stripAmounts(rest.join("\n")));
  return [cleaned, ...prices].filter(Boolean).join("\n");
}

export function quoteReplaceRequests(values: Partial<Record<(typeof quotePlaceholderKeys)[number], string>>): QuoteTextRequest[] {
  return quotePlaceholderKeys.flatMap((key) => {
    const value = quotePlaceholderText(values[key] ?? "");
    if (key === "main_materials" && !value) {
      return [
        quoteTextRequest("Supply of {{main_materials}} as required.", ""),
        quoteTextRequest("Supply of {{main_materials}} as required", ""),
      ];
    }
    return [quoteTextRequest(`{{${key}}}`, value)];
  });
}
