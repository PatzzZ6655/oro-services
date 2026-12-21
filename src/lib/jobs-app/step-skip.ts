import { notionDateProperty } from "@/lib/platform/notion-date";

export type SkippableStep = "intro" | "sms" | "book" | "quote";

export type SkipPlan = {
  step: SkippableStep;
  at: string;
  status: string;
  notion: Record<string, unknown> | null;
  sends: false;
};

/** What Skip writes. It never sends. The first booking text changes neither the contact time nor the status. */
export function planStepSkip(input: { step: SkippableStep; status: string; quoteFirst: boolean; now: string }): SkipPlan {
  const at = input.now;
  const status = input.status.trim();
  if (input.step === "sms" || input.step === "quote") return { step: input.step, at, status, notion: null, sends: false };
  if (input.step === "intro") {
    return {
      step: "intro",
      at,
      status,
      sends: false,
      notion: {
        "Intro Email status": { select: { name: "skipped" } },
        "Intro Email at": notionDateProperty({ start: at, timeZone: "Australia/Melbourne" }),
      },
    };
  }
  const quoting = /^quoting/i.test(status);
  const notion = input.quoteFirst && !quoting ? { Status: { select: { name: "Quoting" } } } : null;
  return { step: "book", at, status: notion ? "Quoting" : status, notion, sends: false };
}
