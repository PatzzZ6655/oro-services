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
export function leaveFeedbackCopy(input: { business: FeedbackBusiness; address: string; link: string; firstName?: string; reply?: boolean }): FeedbackCopy {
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
  const reply = input.reply !== false;
  const subject = threadSubject(place, input.business);
  return {
    sms,
    subject: reply ? replySubject(subject) : subject,
    email,
    thread: reply ? "This reply stays on this job's one email thread. Nothing is sent." : "No intro email was sent, so this is a new email, not a reply. Nothing is sent.",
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

export function quoteLine(stars: number, comment: string, score: number | null = null): string {
  const words = score == null ? (stars === 1 ? "1 star" : `${stars} stars`) : `${score}/10`;
  const text = comment.trim();
  return text ? `Tenant feedback: "${text}" (${words})` : `Tenant feedback: (${words})`;
}

export type FeedbackKind = "good" | "mid" | "follow-up";

/** Older 1–5 rows. 4–5 can be quoted. 3 is stored only. 1–2 needs a follow-up. */
export function feedbackKind(stars: number): FeedbackKind {
  if (stars >= 4) return "good";
  if (stars === 3) return "mid";
  return "follow-up";
}

/** 0–10 scores. 0–5 needs a follow-up. 6–7 is stored only. 8–10 can be quoted. */
export const lowScoreMax = 5;

export function scoreKind(score: number): FeedbackKind {
  if (score >= 8) return "good";
  if (score >= 6) return "mid";
  return "follow-up";
}

export function rowKind(row: { stars: number; score: number | null }): FeedbackKind {
  return row.score == null ? feedbackKind(row.stars) : scoreKind(row.score);
}

export function scoreLabel(row: { stars: number; score: number | null }): string {
  if (row.score == null) return row.stars === 1 ? "1 star" : `${row.stars} stars`;
  return `${row.score}/10`;
}

export function feedbackAverages(rows: readonly { stars: number; score: number | null }[]): {
  scoreMean: number | null;
  scoreCount: number;
  starMean: number | null;
  starCount: number;
} {
  const scores = rows.filter((row) => row.score != null).map((row) => row.score as number);
  const stars = rows.filter((row) => row.score == null).map((row) => row.stars);
  const mean = (values: number[]) => (values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length);
  return { scoreMean: mean(scores), scoreCount: scores.length, starMean: mean(stars), starCount: stars.length };
}

export function slackPreview(input: { business: FeedbackBusiness; address: string; stars: number; comment: string; score?: number | null }): string {
  const comment = input.comment.trim() || "No comment.";
  return [
    `${companyName(input.business)} · ${input.address.trim() || "No address"}`,
    scoreLabel({ stars: input.stars, score: input.score ?? null }),
    comment,
    "Preview only. Nothing was posted to Slack. The property manager was not told.",
  ].join("\n");
}
