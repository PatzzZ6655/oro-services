/**
 * Pat's In Progress / Depart messages.
 * A " / " in the approved sentence is a choice. The UI shows those as chips.
 * The stored parts join back to the approved sentence, including the slashes.
 * Variants 1–5 are unchanged. 6–9 were added later.
 */

import { firstName } from "@/lib/jobs-app/contact-groups";

export type SmsBit = { kind: "text"; text: string } | { kind: "choice"; options: readonly [string, string] };

/** The name all nine variants put in [Name]. A blank name stays blank so the filler keeps its fallback. */
export function onTheWayGreetingName(name: string): string {
  return firstName(name);
}

export type OnTheWayVariant = {
  id: "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9";
  label: string;
  parts: readonly SmsBit[];
};

export const onTheWayMinuteChips = [
  { value: "15", label: "15 min" },
  { value: "30", label: "30 min" },
  { value: "1 hour", label: "1 hour" },
] as const;

function text(value: string): SmsBit {
  return { kind: "text", text: value };
}

function choice(left: string, right: string): SmsBit {
  return { kind: "choice", options: [left, right] };
}

export const onTheWayVariants: readonly OnTheWayVariant[] = [
  {
    id: "1",
    label: "Up next",
    parts: [
      text(
        "Hi [Name], it's Pat from [Brand]. Your repair at [Address] is up next on our schedule today, and we'll see you shortly. Thanks!",
      ),
    ],
  },
  {
    id: "2",
    label: "Materials or another job",
    parts: [
      text("Hi [Name], it's Pat from [Brand]. "),
      choice("Just grabbing materials for the job at [Address]", "finishing up another job first"),
      text(", then heading to you. Should be there "),
      choice("around [Time]", "in about [xx] mins"),
      text(". Thanks!"),
    ],
  },
  {
    id: "3",
    label: "On my way",
    parts: [
      text("Hi [Name], Pat from [Brand] here. On my way to [Address] now, "),
      choice("about [xx] mins away", "should be there around [Time]"),
      text(". See you soon!"),
    ],
  },
  {
    id: "4",
    label: "Running behind",
    parts: [
      text("Hi [Name], Pat from [Brand]. Running a little behind today ("),
      choice("traffic", "previous job ran over"),
      text("). Now expecting to be at [Address] around [Time]. Sorry for the wait!"),
    ],
  },
  {
    id: "5",
    label: "Running ahead",
    parts: [
      text(
        "Hi [Name], Pat from [Brand]. We're running ahead of schedule and can be at [Address] around [Time] if that suits. Just reply if you'd prefer the original time. Thanks!",
      ),
    ],
  },
  {
    id: "6",
    label: "At the door",
    parts: [
      text("Hi [Name], it's Pat from [Brand]. I'm here at [Address], out the front. Could you "),
      choice("open up", "come out"),
      text(" when you get a sec? Thanks!"),
    ],
  },
  {
    id: "7",
    label: "No answer",
    parts: [
      text(
        "Hi [Name], it's Pat from [Brand]. I'm here at [Address] and I've knocked, but there's no answer. Please give me a call or text back when you can. Thanks!",
      ),
    ],
  },
  {
    id: "8",
    label: "Quote inspection",
    parts: [
      text("Hi [Name], it's Pat from [Brand]. Heading over to [Address] to have a look and measure up for the quote, "),
      choice("about [xx] mins away", "there around [Time]"),
      text(". See you soon!"),
    ],
  },
  {
    id: "9",
    label: "Can't make it today",
    parts: [
      text("Hi [Name], Pat from [Brand]. Sorry, "),
      choice("I've got a flat tyre", "I've been called out to an urgent gas leak"),
      text(", so I can't make it to [Address] today. Would "),
      choice("tomorrow", "another day"),
      text(" suit? Sorry again, and thanks for understanding."),
    ],
  },
];

export function onTheWayVariant(id: string): OnTheWayVariant | null {
  return onTheWayVariants.find((item) => item.id === id) ?? null;
}

/** The approved sentence, with " / " between each pair of choices. */
export function onTheWayApproved(id: string): string {
  const variant = onTheWayVariant(id);
  if (!variant) return "";
  return variant.parts
    .map((part) => (part.kind === "text" ? part.text : part.options.join(" / ")))
    .join("");
}

/** First option of each choice. Placeholders are still in the text. */
export function onTheWayDefault(id: string): string {
  return resolveOnTheWay(id, []);
}

/** A choice that opens the message, or follows . ! ?, starts with a capital. */
export function choiceAtSentenceStart(before: string, option: string): string {
  const previous = before.trimEnd();
  const starts = previous.length === 0 || /[.!?]$/.test(previous);
  if (!starts) return option;
  return option.replace(/^(\s*)(\p{Ll})/u, (_, lead: string, letter: string) => lead + letter.toUpperCase());
}

export function resolveOnTheWay(id: string, indexes: readonly number[]): string {
  const variant = onTheWayVariant(id);
  if (!variant) return "";
  let built = "";
  let choice = 0;
  for (const part of variant.parts) {
    if (part.kind === "text") {
      built += part.text;
      continue;
    }
    const picked = indexes[choice] ?? 0;
    choice += 1;
    built += choiceAtSentenceStart(built, part.options[picked === 1 ? 1 : 0]);
  }
  return built;
}

export function onTheWayChoices(id: string): Array<readonly [string, string]> {
  const variant = onTheWayVariant(id);
  if (!variant) return [];
  return variant.parts.flatMap((part) => (part.kind === "choice" ? [part.options] : []));
}
