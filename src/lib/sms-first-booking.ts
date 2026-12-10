import { firstName } from "@/lib/jobs-app/contact-groups";
import { tenantWorkDescription } from "@/lib/jobs-app/tenant-text";
import { cleanJobDetails, quoteFirstSentence, type JobDetails, type WorkSpan, type WorkVisits } from "@/lib/jobs-app/job-details";
import { smsAgencyName, smsReplyGreetingName } from "@/lib/sms-reply-tenants";

const accessSentence: Record<Exclude<JobDetails["area"], "">, string> = {
  inside: "We'll need someone home to let us in.",
  outside: "You won't need to be home.",
  roof: "You won't need to be home.",
  both: "We'll need someone home for the inside part.",
};

const inspectSms = "We'll need to take a look first to confirm how long it'll take.";

const durationPhrase: Record<Exclude<WorkSpan, "" | "inspect" | "quote">, string> = {
  hours: "about 1–2 hours",
  half: "about half a day",
  day: "about 1 day",
  days: "about a few days",
};

/** One tenant uses a first name. Two use both first names. Three or more say all. */
export function firstBookingGreetingName(contacts: readonly { name: string }[]): string {
  if (contacts.length >= 2) return smsReplyGreetingName(contacts);
  const name = contacts[0]?.name.trim() ?? "";
  return firstName(name) || name;
}

/** Number plain description lines. A line that is already numbered stays as written. */
export function firstBookingWorkLines(description: string): string[] {
  const lines = tenantWorkDescription(description).split(/\n+/).map((line) => line.trim()).filter(Boolean);
  return lines.flatMap((line, index) => {
    if (/^\d+[.)]\s+\S/.test(line)) return [line];
    const text = line.replace(/^[-•*]\s+/, "").trim();
    return text ? [`${index + 1}. ${text}`] : [];
  });
}

function visitPhrase(visits: WorkVisits): string {
  if (visits === "1") return "just one visit";
  if (visits === "2") return "likely 2 visits";
  if (visits === "3") return "likely 3 or more visits";
  return "";
}

function visitSentence(visits: WorkVisits): string {
  if (visits === "1") return "It should only need one visit.";
  if (visits === "2") return "It'll likely need 2 visits.";
  if (visits === "3") return "It'll likely need 3 or more visits.";
  return "";
}

/** Access, duration, and visit count in the short form. A missing piece is left out. */
export function firstBookingEffort(details: { area?: string; time?: string; visits?: string } | null | undefined): string {
  const chosen = cleanJobDetails({
    area: details?.area as JobDetails["area"],
    time: details?.time as JobDetails["time"],
    visits: details?.visits as JobDetails["visits"],
  });
  const access = chosen.area ? accessSentence[chosen.area] : "";
  if (chosen.time === "quote") return [access, quoteFirstSentence].filter(Boolean).join(" ");
  if (chosen.time === "inspect" || chosen.visits === "inspect") return [access, inspectSms].filter(Boolean).join(" ");
  const duration = chosen.time ? durationPhrase[chosen.time] : "";
  const visit = visitPhrase(chosen.visits);
  const effort = duration && visit ? `It should take ${duration}, ${visit}.` : duration ? `It should take ${duration}.` : visitSentence(chosen.visits);
  return [access, effort].filter(Boolean).join(" ");
}

/**
 * The first booking text when the intro has a work list or access, duration, or visits.
 * An empty string means the existing template should stay.
 */
export function firstBookingSms(input: {
  greetingName: string;
  brand: string;
  address: string;
  description: string;
  agency?: string;
  details?: { area?: string; time?: string; visits?: string } | null;
}): string {
  const lines = firstBookingWorkLines(input.description);
  const effort = firstBookingEffort(input.details);
  if (lines.length === 0 && !effort) return "";
  const name = input.greetingName.trim() || "there";
  const brand = input.brand.trim();
  const address = input.address.trim();
  const agency = smsAgencyName(input.agency ?? "");
  const who = brand ? `Pat from ${brand} here. ` : "Pat here. ";
  const place = address ? ` for ${address}` : "";
  const order = agency ? `We've got a work order from ${agency}${place}` : `We've got a work order${place}`;
  const closing = "When suits you for us to come by? Happy to work around you, including after 5pm or weekends. Thanks!";
  const tail = effort ? `${effort} ${closing}` : closing;
  const lead = `Hi ${name}, ${who}${order}${lines.length > 0 ? ":" : "."}`;
  return [lead, ...lines, tail].join("\n");
}
