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

export type FeedbackCopy = { sms: string; subject: string; email: string };

/** One company message after Leave. It is a preview until sending is switched on. */
export function leaveFeedbackCopy(input: { business: FeedbackBusiness; address: string; link: string }): FeedbackCopy {
  const company = companyName(input.business);
  const place = input.address.trim() || "your place";
  const sms = `Hi, this is ${company}. The job at ${place} is done. Thanks for your patience. How did we go? ${input.link}`;
  const email = [`Hi,`, ``, `The job at ${place} is done. Thanks for your patience.`, ``, `How did we go?`, input.link, ``, company].join("\n");
  return { sms, subject: "How did we go?", email };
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
