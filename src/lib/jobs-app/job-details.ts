export type WorkArea = "" | "inside" | "outside" | "roof" | "both";
export type WorkSpan = "" | "hours" | "half" | "day" | "days";
export type WorkVisits = "" | "1" | "2" | "3";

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

const timeLine: Record<Exclude<WorkSpan, "">, string> = {
  hours: "1–2 hours",
  half: "half a day",
  day: "1 day",
  days: "a few days",
};

const visitsLine: Record<Exclude<WorkVisits, "">, string> = {
  "1": "It should only need one visit.",
  "2": "It'll likely need 2 visits, and we'll confirm each one with you.",
  "3": "It'll likely need 3 or more visits, and we'll confirm each one with you.",
};

export function cleanJobDetails(value: Partial<JobDetails> | null | undefined): JobDetails {
  const area = value?.area;
  const time = value?.time;
  const visits = value?.visits;
  return {
    area: area === "inside" || area === "outside" || area === "roof" || area === "both" ? area : "",
    time: time === "hours" || time === "half" || time === "day" || time === "days" ? time : "",
    visits: visits === "1" || visits === "2" || visits === "3" ? visits : "",
  };
}

/** Empty when nothing is picked. Each unpicked line is left out. */
export function jobDetailsBlock(details: Partial<JobDetails> | null | undefined): string {
  const chosen = cleanJobDetails(details);
  const lines: string[] = [];
  if (chosen.area) lines.push(`• ${areaLine[chosen.area]}`);
  if (chosen.time) lines.push(`• The work should take about ${timeLine[chosen.time]}.`);
  if (chosen.visits) lines.push(`• ${visitsLine[chosen.visits]}`);
  if (lines.length === 0) return "";
  return ["To give you a better idea of what's involved:", "", ...lines].join("\n");
}
