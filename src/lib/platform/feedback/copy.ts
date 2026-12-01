export type FeedbackBusiness = "emoro" | "emporo";

/** Sample job for the shadow preview. The tenant phone is 0430016655. Nothing is sent to it. */
export const testFeedbackJob = {
  id: "42691037-f9ca-8108-8198-eee20eec5c6a",
  jobId: "42691037-f9ca-8108-8198-eee20eec5c6a",
  business: "emoro" as const,
  address: "TEST 1 Test Street, Testville",
  phone: "0430016655",
};

export function companyName(business: FeedbackBusiness): string {
  return business === "emoro" ? "Emoro Building" : "Emporo Plumbing";
}

export type FeedbackCopy = { sms: string; subject: string; email: string; thread: string };

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || "there";
}

/** The intro email subject. A reply keeps that subject and adds Re:. */
export function threadSubject(address: string, business: FeedbackBusiness): string {
  return `Repair Request At ${address.trim() || "your place"} – ${companyName(business)}`;
}

export function replySubject(original: string): string {
  const subject = original.trim();
  if (!subject) return "Re: your job";
  return /^re:/i.test(subject) ? subject : `Re: ${subject}`;
}

/** One company message after Leave. The email would reply on the job thread. The SMS is a preview only. */
export function leaveFeedbackCopy(input: { business: FeedbackBusiness; address: string; link: string; firstName?: string }): FeedbackCopy {
  const company = companyName(input.business);
  const place = input.address.trim() || "your place";
  const who = firstName(input.firstName ?? "");
  const sms = `Hi, this is ${company}. The job at ${place} is done. Thanks for your patience. How did we go? ${input.link}`;
  const email = [
    `Hi ${who},`,
    "",
    `The job at ${place} is done. Thanks for your patience.`,
    "",
    "How did we go?",
    input.link,
    "",
    "Just reply to this email whenever it suits you.",
    "",
    "Kind regards,",
    company,
  ].join("\n");
  return {
    sms,
    subject: replySubject(threadSubject(place, input.business)),
    email,
    thread: "This reply stays on this job's one email thread. Nothing is sent.",
  };
}

/** Company follow-up after 1–2 stars. It is a reply, not a new thread, and it is not an SMS. */
export function followUpLetter(input: { firstName: string; business: FeedbackBusiness; address: string }): string {
  const who = firstName(input.firstName);
  const company = companyName(input.business);
  const place = input.address.trim() || "your place";
  return [
    `Hi ${who},`,
    "",
    `Thanks for taking the time to share your feedback on the recent work at ${place}. We're sorry to hear it didn't fully meet your expectations.`,
    "",
    "We'd really appreciate it if you could let us know what didn't go well, or what we could have done better. Your feedback helps us improve, and if anything needs fixing, we're happy to come back and sort it out.",
    "",
    "Just reply to this email whenever it suits you.",
    "",
    "Kind regards,",
    company,
  ].join("\n");
}

/** 21:00 through 07:59 Melbourne waits until 08:00. 08:00 through 20:59 would go straight away. */
export function quietHours(now = new Date()): { queued: boolean; note: string } {
  const hour = Number(new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Melbourne", hour: "numeric", hourCycle: "h23" }).format(now));
  const queued = hour >= 21 || hour < 8;
  return { queued, note: queued ? "Queued until 08:00 Melbourne time." : "Would reply on the job thread now." };
}

export function quoteLine(stars: number, comment: string): string {
  const words = stars === 1 ? "1 star" : `${stars} stars`;
  const text = comment.trim();
  return text ? `Tenant feedback: "${text}" (${words})` : `Tenant feedback: (${words})`;
}

export type FeedbackKind = "good" | "mid" | "follow-up";

/** 4–5 can be quoted. 3 is stored only. 1–2 needs a follow-up. */
export function feedbackKind(stars: number): FeedbackKind {
  if (stars >= 4) return "good";
  if (stars === 3) return "mid";
  return "follow-up";
}

export function slackPreview(input: { business: FeedbackBusiness; address: string; stars: number; comment: string }): string {
  const comment = input.comment.trim() || "No comment.";
  return [
    `${companyName(input.business)} · ${input.address.trim() || "No address"}`,
    `${input.stars} stars`,
    comment,
    "Preview only. Nothing was posted to Slack. The property manager was not told.",
  ].join("\n");
}
