import type { InvoiceTask } from "./invoice";

type Narrative = {
  primaryObjective: string;
  tasks: InvoiceTask[];
  recommendation: string;
  recommendationOn: boolean;
};

const headings = ["Project Scope", "Work Completed", "Recommendations"] as const;

/** Contains only reviewed narrative fields; never copies financial or identity data. */
export function formatInvoiceNarrative(value: Narrative): string {
  const tasks = value.tasks
    .filter(task => task.label.trim() || task.text.trim())
    .map(task => "- " + [task.label.trim(), task.text.trim()].filter(Boolean).join(": "))
    .join("\n");
  return `Project Scope:\n${value.primaryObjective.trim()}\n\nWork Completed:\n${tasks}\n\nRecommendations:\n${value.recommendationOn ? value.recommendation.trim() : ""}`;
}

export type NarrativeParse = { ok: true; value: Narrative } | { ok: false; error: string };

export function parseInvoiceNarrative(raw: string): NarrativeParse {
  if (raw.length > 12000) return { ok: false, error: "The wording is too long. Shorten it before applying." };
  const sections: string[][] = [[], [], []];
  let active = -1;
  for (const line of raw.replace(/\r\n?/g, "\n").split("\n")) {
    const title = line.trim().replace(/^#{1,6}\s+/, "").replace(/^\*\*(.*?)\*\*\s*:?(.*)$/, "$1$2").replace(/:\s*$/, "").toLowerCase();
    const next = headings.findIndex(heading => heading.toLowerCase() === title || (heading === "Recommendations" && title === "recommendation"));
    if (next >= 0) {
      if (next !== active + 1) return { ok: false, error: "Keep each of the three headings once, in the displayed order." };
      active = next;
      continue;
    }
    if (active < 0) {
      if (line.trim()) return { ok: false, error: "Paste only the three narrative sections, starting with Project Scope." };
      continue;
    }
    sections[active]!.push(line);
  }
  if (active !== 2) return { ok: false, error: "All three headings are required, even if Recommendations is blank." };
  const primaryObjective = sections[0]!.join("\n").trim();
  const completed = sections[1]!.join("\n").trim();
  const recommendation = sections[2]!.join("\n").trim();
  if (!primaryObjective && !completed) return { ok: false, error: "Enter the actual scope or completed work." };
  // Preserve all prose and paragraph breaks without guessing separate task headings.
  const tasks = completed ? completed.split(/\n(?=\s*(?:[-•*]|\d+[.)])\s+)/).map(part => {
    const text = part.trim().replace(/^(?:[-•*]|\d+[.)])\s+/, "");
    return { label: "", text };
  }).filter(task => task.text.trim()) : [{ label: "", text: "" }];
  if (tasks.length > 12 || tasks.some(task => task.text.length > 4000) || primaryObjective.length > 4000 || recommendation.length > 4000) {
    return { ok: false, error: "Use up to 12 work items and shorten long sections before applying." };
  }
  return { ok: true, value: { primaryObjective, tasks, recommendation, recommendationOn: Boolean(recommendation) } };
}
