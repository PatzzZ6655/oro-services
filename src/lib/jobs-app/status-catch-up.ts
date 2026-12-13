import { mapStatus, type MainStatus } from "@/lib/job-status/map";

const mainOrder: readonly MainStatus[] = ["new", "contacting", "quoting", "in_progress", "finished", "invoicing", "complete", "closed"];

export type CatchStepId = "intro" | "sms" | "book" | "quote";

export type CatchUpFacts = {
  from: string;
  to: string;
  quoteFirst: boolean;
  vacant: boolean;
  hasTenantPhone: boolean;
  introRecorded: boolean;
  smsRecorded: boolean;
  bookRecorded: boolean;
  quoteRecorded: boolean;
};

export type CatchUpStep = { id: CatchStepId; label: string };

const labels: Record<CatchStepId, string> = {
  intro: "Intro email",
  sms: "First booking text",
  book: "Book a time",
  quote: "Quote",
};

export function statusMove(from: string, to: string): "forward" | "back" | "side" {
  if (from.trim() === to.trim()) return "side";
  const left = rank(from);
  const right = rank(to);
  if (left < 0 || right < 0 || left === right) return "side";
  return right > left ? "forward" : "back";
}

function rank(status: string): number {
  const main = mapStatus(status)?.main;
  return main ? mainOrder.indexOf(main) : -1;
}

/** Steps a forward status jumps past. Quoting itself is not past the quote. */
export function stepsPassed(status: string, quoteFirst: boolean): CatchStepId[] {
  const place = rank(status);
  const quoting = mainOrder.indexOf("quoting");
  const working = mainOrder.indexOf("in_progress");
  const steps: CatchStepId[] = [];
  const contactPassed = place >= quoting || contactMoved(status);
  if (contactPassed) steps.push("intro", "sms");
  if (quoteFirst && place > quoting) steps.push("quote");
  const name = status.trim();
  if (place >= working || name === "Scheduled" || name.endsWith("(Scheduled)")) steps.push("book");
  return steps;
}

function contactMoved(status: string): boolean {
  const name = status.trim();
  if (!name || /^new work order$/i.test(name) || /^draft$/i.test(name)) return false;
  if (/^contacting tenant 0$/i.test(name)) return false;
  if (/^quoting( \(contacting tenant\))?$/i.test(name)) return false;
  return true;
}

function recorded(facts: CatchUpFacts, id: CatchStepId): boolean {
  if (id === "intro") return facts.introRecorded;
  if (id === "sms") return facts.smsRecorded;
  if (id === "book") return facts.bookRecorded;
  return facts.quoteRecorded;
}

/** Missing steps for a forward move. Backward and sideways return none, so the status saves as it does today. */
export function catchUpSteps(facts: CatchUpFacts): CatchUpStep[] {
  if (statusMove(facts.from, facts.to) !== "forward") return [];
  return stepsPassed(facts.to, facts.quoteFirst).flatMap((id) => {
    if (facts.vacant && (id === "intro" || id === "sms")) return [];
    if (!facts.hasTenantPhone && id === "sms") return [];
    if (recorded(facts, id)) return [];
    return [{ id, label: labels[id] }];
  });
}
