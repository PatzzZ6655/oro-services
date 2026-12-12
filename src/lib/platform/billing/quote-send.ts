import { bricksQuoteBody, bricksSendTarget, isBricksAgentAddress } from "@/lib/platform/billing/bricks";
import { smtpReplyHeader } from "@/lib/platform/gmail-ids";
import { billingShadowEnabled, isBillingTestJob } from "@/lib/platform/billing/gate";
import { quoteRecipient, quoteReply, quoteTestRecipient, type QuoteCompany } from "@/lib/platform/billing/quote-mail";
import type { QuoteLine } from "@/lib/platform/billing/quote-flow";
import type { BillingJob } from "@/lib/platform/billing/types";

export type QuoteDelivery = {
  to: string;
  subject: string;
  text: string;
  inReplyTo: string;
  references: string;
  cc?: string;
  attachments?: { filename: string; content: Buffer; contentType: string }[];
};

/** Pat has pressed Send. A real job is refused. A TEST job goes only to the test inbox. */
export async function deliverQuoteReply(input: {
  env: object;
  job: BillingJob;
  company: QuoteCompany;
  kind: "email" | "formal";
  address: string;
  subject: string;
  threadId: string;
  scope?: string;
  lines?: readonly QuoteLine[];
  amount?: string;
  priceLine?: string;
  bricks?: boolean;
  pdf?: Uint8Array;
  send: (message: QuoteDelivery) => Promise<boolean>;
}): Promise<{ sent: boolean; message: string; to: string }> {
  const flagOn = billingShadowEnabled(input.env);
  const testJob = isBillingTestJob(input.job);
  const who = input.bricks ? bricksSendTarget({ testJob, flagOn }) : quoteRecipient({ testJob, flagOn });
  if ("blocked" in who) return { sent: false, message: who.blocked, to: "" };
  if (who.to !== quoteTestRecipient || isBricksAgentAddress(who.to)) return { sent: false, message: "Nothing was sent.", to: "" };
  const mail = input.bricks
    ? { subject: input.subject.trim() || "Quote", text: bricksQuoteBody({ company: input.company, amountEx: input.amount ?? "", comments: input.scope ?? "" }).text }
    : quoteReply({
      company: input.company,
      kind: input.kind,
      address: input.address,
      subject: input.subject,
      scope: input.scope,
      lines: input.lines,
      amount: input.amount,
      priceLine: input.priceLine,
    });
  const sent = await input.send({
    to: who.to,
    subject: mail.subject,
    text: mail.text,
    inReplyTo: smtpReplyHeader(input.threadId),
    references: smtpReplyHeader(input.threadId),
    cc: "",
    ...(input.kind === "formal" && input.pdf
      ? { attachments: [{ filename: "quote.pdf", content: Buffer.from(input.pdf), contentType: "application/pdf" }] }
      : {}),
  });
  const note = input.bricks
    ? "Sent to the test inbox only. Bricks + Agent was not emailed."
    : "Sent to the test inbox only. The property manager was not emailed.";
  return { sent, message: sent ? note : "The email was not sent.", to: who.to };
}
