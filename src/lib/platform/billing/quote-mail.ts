import type { QuoteLine } from "@/lib/platform/billing/quote-flow";
import { emailQuoteText, withoutInspectionCaveat } from "@/lib/platform/billing/quote-flow";
import { quoteMoneyFields, quotePriceLine } from "@/lib/platform/billing/money";

/** Test sends go here and nowhere else. Real property managers are not recipients. */
export const quoteTestRecipient = "zhuyubskl@gmail.com";

export type QuoteCompany = "emoro" | "emporo";

export function companySignOff(company: QuoteCompany): string {
  return company === "emporo" ? "Emporo Plumbing" : "Emoro Building";
}

/** A stored PM thread is a reply. No thread is a new email. */
export function quotePreviewThread(input: { clientThread?: string; storedThread?: string; clientSubject?: string; storedSubject?: string; fallbackSubject: string }): { threadId: string; subject: string; reply: "Reply in the existing thread" | "New email" } {
  const threadId = (input.clientThread ?? "").trim() || (input.storedThread ?? "").trim();
  const clientSubject = (input.clientSubject ?? "").trim();
  const storedSubject = (input.storedSubject ?? "").trim();
  const generic = !clientSubject || clientSubject === input.fallbackSubject;
  const subject = generic && storedSubject ? storedSubject : (clientSubject || storedSubject || input.fallbackSubject);
  return { threadId, subject, reply: threadId ? "Reply in the existing thread" : "New email" };
}

export function replySubject(subject: string): string {
  const trimmed = subject.replace(/[\r\n]+/g, " ").trim();
  if (!trimmed) return "Quote";
  return /^re:/i.test(trimmed) ? trimmed : `Re: ${trimmed}`;
}

/** Email text from the description and amount Pat typed. Job notes are not read. Nothing is sent. */
export function simpleQuoteEmail(input: { company: QuoteCompany; address: string; description: string; amountEx: string }): { subject: string; text: string; amountEx: string; amountInc: string } | null {
  const description = input.description.replace(/[ \t]+/g, " ").trim();
  const money = quoteMoneyFields(input.amountEx);
  const price = quotePriceLine(input.amountEx);
  if (!description || !money || !price) return null;
  const place = input.address.replace(/\s+/g, " ").trim() || "the property";
  const text = `Hi,\n\nThanks for the note about ${place}.\n\n${description}\n\n${price}\n\nLet me know if you'd like us to go ahead.\n\nKind regards,\nPat\n${companySignOff(input.company)}`;
  return { subject: `Quote for ${place}`, text, amountEx: money.ex, amountInc: money.inc };
}

/** Covering note for a quote reply. The property manager is the reader. A tenant is not copied. */
export function quoteReply(input: {
  company: QuoteCompany;
  kind: "email" | "formal";
  address: string;
  subject: string;
  scope?: string;
  lines?: readonly QuoteLine[];
  amount?: string;
  priceLine?: string;
}): { subject: string; text: string } {
  const brand = companySignOff(input.company);
  const place = input.address.trim() || "the property";
  const sign = `Kind regards,\nPat\n${brand}`;
  const price = input.priceLine?.trim() ? `${input.priceLine.trim()}\n\n` : "";
  const body = input.kind === "formal"
    ? `Hi,\n\nThanks for the note about ${place}. I've attached the quote as a PDF.\n\n${price}Happy to book it in once you're happy with it.\n\n${sign}`
    : `Hi,\n\nThanks for the note about ${place}. Here's the quote.\n\n${emailQuoteText({ scope: input.scope ?? "", lines: input.lines ?? [], amount: input.amount ?? "" })}\n\n${price}Let me know if you'd like us to go ahead.\n\n${sign}`;
  return { subject: replySubject(input.subject), text: withoutInspectionCaveat(body) };
}

/** A TEST job with the flag on may send, and only to the test inbox. The PM address is never used. */
export function quoteRecipient(input: { testJob: boolean; flagOn: boolean }): { to: string } | { blocked: string } {
  if (!input.flagOn) return { blocked: "Shadow quoting is off. Nothing was sent." };
  if (!input.testJob) return { blocked: "Real-job quote email is not switched on. Nothing was sent." };
  return { to: quoteTestRecipient };
}

export type MailNote = { from: string; body: string };

export function looksLikeApproval(text: string): boolean {
  const line = text.replace(/\s+/g, " ").trim();
  if (!line || line.length > 240) return false;
  if (/\b(not approved|not ok|don't go ahead|do not go ahead|don't proceed|do not proceed)\b/i.test(line)) return false;
  return /^(ok|okay|k|approved|approve|go ahead|please proceed|yes please|yes, please)\b[.! ]*$/i.test(line);
}

export function approvalPrompt(messages: readonly MailNote[], pmEmail: string): { show: boolean; excerpt: string } {
  const pm = pmEmail.trim().toLowerCase();
  if (!pm) return { show: false, excerpt: "" };
  const hit = messages.find((message) => message.from.toLowerCase().includes(pm) && looksLikeApproval(message.body));
  if (!hit) return { show: false, excerpt: "" };
  return { show: true, excerpt: hit.body.replace(/\s+/g, " ").trim().slice(0, 140) };
}

/** PM thread text when we have it, otherwise the stored job description. */
export function searchWork(input: { description?: string; pmEmail?: string; messages?: readonly MailNote[] }): string {
  const fromPm = pmWorkDescription(input.messages ?? [], input.pmEmail ?? "");
  if (fromPm) return fromPm;
  const description = (input.description ?? "").trim();
  if (!description || looksLikeApproval(description)) return "";
  return withoutInspectionCaveat(description);
}

/** The work the PM asked for, not a later one-word approval. */
export function pmWorkDescription(messages: readonly MailNote[], pmEmail: string): string {
  const pm = pmEmail.trim().toLowerCase();
  const notes = messages.filter((message) => message.from.toLowerCase().includes(pm) && !looksLikeApproval(message.body));
  const best = notes.slice().sort((left, right) => right.body.length - left.body.length)[0];
  return withoutInspectionCaveat(best?.body ?? "");
}
