import { deriveMoney } from "@/lib/platform/invoices/tokens";
import { companySignOff, quoteTestRecipient, type QuoteCompany } from "@/lib/platform/billing/quote-mail";
import { withoutInspectionCaveat } from "@/lib/platform/billing/quote-flow";

export const bricksReplyAddress = "reply@bricksandagent.com";

export type BricksKind = "request" | "reminder" | "accepted" | "work-order" | "other";

export type BricksJob = {
  jobNumber: string;
  reference: string;
  tradeUrl: string;
  kind: BricksKind;
};

export function isBricksAgentAddress(value: string): boolean {
  return /@bricksandagent\.com\b/i.test(value);
}

export function parseBricksAgent(input: { from?: string; subject?: string; body?: string }): BricksJob | null {
  const from = input.from ?? "";
  const subject = (input.subject ?? "").replace(/\s+/g, " ").trim();
  const body = input.body ?? "";
  const haystack = `${from}\n${subject}\n${body}`;
  const known = /Quote request \(|Reminder to provide a quote|QUOTE ACCEPTED|Work order for the job/i.test(subject);
  if (!isBricksAgentAddress(haystack) && !/trade\.bricksandagent\.com/i.test(haystack) && !known) return null;
  const jobNumber = /Quote request \((\d+)\)/i.exec(subject)?.[1]
    ?? /job \((\d+)\)/i.exec(`${subject} ${body}`)?.[1]
    ?? "";
  const reference = /Reference Number:\s*([A-Za-z0-9]+)/i.exec(`${subject} ${body}`)?.[1] ?? "";
  const tradeUrl = /https:\/\/trade\.bricksandagent\.com\/external\/overview\/[^\s)<]+/i.exec(body)?.[0] ?? "";
  const kind: BricksKind = /QUOTE ACCEPTED/i.test(subject)
    ? "accepted"
    : /^Work order for the job/i.test(subject)
      ? "work-order"
      : /^Reminder to provide a quote/i.test(subject)
        ? "reminder"
        : /^Quote request \(/i.test(subject)
          ? "request"
          : "other";
  if (!jobNumber && !reference && !tradeUrl && kind === "other") return null;
  return { jobNumber, reference, tradeUrl, kind };
}

export function bricksAcceptanceMatches(email: { from: string; subject: string; body?: string }, stored: { jobNumber: string; reference: string }): boolean {
  if (!isBricksAgentAddress(email.from)) return false;
  const parsed = parseBricksAgent(email);
  if (!parsed || parsed.kind !== "accepted") return false;
  if (stored.jobNumber && parsed.jobNumber === stored.jobNumber) return true;
  return Boolean(stored.reference && parsed.reference && parsed.reference === stored.reference);
}

/** Ex-GST dollars to the GST-inclusive figure B+A asks for, for example $1,650.00. */
export function bricksInclusiveAmount(amountEx: string): string {
  const money = deriveMoney(amountEx.replace(/[$,]/g, "").trim());
  if (!money) return "";
  const [whole, frac] = money.inc.split(".");
  return `$${Number(whole).toLocaleString("en-AU")}.${frac}`;
}

/** First two lines are the B+A fields. The sign-off stays after Comments. */
export function bricksQuoteBody(input: { company: QuoteCompany; amountEx: string; comments: string }): { amountLine: string; commentLine: string; text: string } {
  const amountLine = `Quote Amount: ${bricksInclusiveAmount(input.amountEx)}`;
  const comment = withoutInspectionCaveat(input.comments).replace(/\s+/g, " ").trim();
  const commentLine = `Comments: [${comment}]`;
  const sign = `Kind regards,\nPat\n${companySignOff(input.company)}`;
  return { amountLine, commentLine, text: `${amountLine}\n${commentLine}\n\n${sign}` };
}

/** The address we would reply to. A TEST send never uses it. */
export function bricksIntendedRecipient(): string {
  return bricksReplyAddress;
}

export function bricksSendTarget(input: { testJob: boolean; flagOn: boolean }): { to: string; intended: string } | { blocked: string } {
  if (!input.flagOn) return { blocked: "Shadow quoting is off. Nothing was sent." };
  if (!input.testJob) return { blocked: "Real-job quote email is not switched on. Nothing was sent." };
  return { to: quoteTestRecipient, intended: bricksReplyAddress };
}
