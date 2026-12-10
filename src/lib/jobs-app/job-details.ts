export type WorkArea = "" | "inside" | "outside" | "roof" | "both";
export type WorkSpan = "" | "hours" | "half" | "day" | "days" | "inspect" | "quote";
export type WorkVisits = "" | "1" | "2" | "3" | "inspect";

/** Stored and mirrored text for the new chip. Existing option ids stay as they are. */
export const inspectFirstLabel = "Inspect first";
export const quoteFirstLabel = "Quote first";

export const quoteFirstSentence = "We'll first visit to inspect the work and prepare a quote for your property manager to approve. Once it's approved, we'll be in touch to arrange a time for the repair.";

export type JobDetails = {
  area: WorkArea;
  time: WorkSpan;
  visits: WorkVisits;
};

export const emptyJobDetails: JobDetails = { area: "", time: "", visits: "" };

const areaLine: Record<Exclude<WorkArea, "">, string> = {
  outside: "We'll mainly be working outside, so you won't need to be home for most of it.",
  inside: "We'll be working inside the home, so we'll need someone there to let us in.",
  roof: "We'll be working on the roof, so you won't need to be home.",
  both: "We'll be working both inside and outside, so we'll need someone home for the inside part.",
};

const timeLine: Record<Exclude<WorkSpan, "" | "inspect" | "quote">, string> = {
  hours: "1–2 hours",
  half: "half a day",
  day: "1 day",
  days: "a few days",
};

const visitsLine: Record<Exclude<WorkVisits, "" | "inspect">, string> = {
  "1": "It should only need one visit.",
  "2": "It'll likely need 2 visits, and we'll confirm each one with you.",
  "3": "It'll likely need 3 or more visits, and we'll confirm each one with you.",
};

export const inspectFirstSentence = "We'll need to take a look on site first before we can confirm how long the work will take and how many visits it will need. Our team will talk it through with you on the day.";

function cleanSpan(value: unknown): WorkSpan {
  if (value === "hours" || value === "half" || value === "day" || value === "days" || value === "inspect" || value === "quote") return value;
  if (typeof value !== "string") return "";
  const text = value.trim().toLowerCase();
  if (text === inspectFirstLabel.toLowerCase()) return "inspect";
  if (text === quoteFirstLabel.toLowerCase()) return "quote";
  return "";
}

function cleanVisits(value: unknown): WorkVisits {
  if (value === "1" || value === "2" || value === "3" || value === "inspect") return value;
  if (typeof value === "string" && value.trim().toLowerCase() === inspectFirstLabel.toLowerCase()) return "inspect";
  return "";
}

export function cleanJobDetails(value: { area?: string; time?: string; visits?: string } | null | undefined): JobDetails {
  const area = value?.area;
  return {
    area: area === "inside" || area === "outside" || area === "roof" || area === "both" ? area : "",
    time: cleanSpan(value?.time),
    visits: cleanVisits(value?.visits),
  };
}

/** Text stored for a chip. Existing ids are unchanged. Inspect first is the words, not a new code. */
export function jobDetailStoredText(value: string): string {
  if (value === "inspect") return inspectFirstLabel;
  if (value === "quote") return quoteFirstLabel;
  return value;
}

export function quoteFirstChosen(details: { time?: string } | null | undefined): boolean {
  return cleanJobDetails(details).time === "quote";
}

export function needsInspectFirst(details: { area?: string; time?: string; visits?: string } | null | undefined): boolean {
  const chosen = cleanJobDetails(details);
  return chosen.time === "inspect" || chosen.visits === "inspect";
}

/** Empty when nothing is picked. Each unpicked line is left out. */
export function jobDetailsBlock(details: { area?: string; time?: string; visits?: string } | null | undefined): string {
  const chosen = cleanJobDetails(details);
  const lines: string[] = [];
  if (chosen.area) lines.push(`• ${areaLine[chosen.area]}`);
  if (chosen.time === "quote") {
    lines.push(`• ${quoteFirstSentence}`);
  } else if (chosen.time === "inspect" || chosen.visits === "inspect") {
    lines.push(`• ${inspectFirstSentence}`);
  } else {
    if (chosen.time) lines.push(`• The work should take about ${timeLine[chosen.time]}.`);
    if (chosen.visits) lines.push(`• ${visitsLine[chosen.visits]}`);
  }
  if (lines.length === 0) return "";
  return ["To give you a better idea of what's involved:", "", ...lines].join("\n");
}
