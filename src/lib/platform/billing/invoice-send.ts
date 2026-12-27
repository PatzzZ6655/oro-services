import { invoiceSendTarget, invoiceTestRecipient, type InvoiceMailVariant } from "@/lib/platform/billing/invoice-mail";

export type InvoiceDelivery = {
  to: string;
  cc?: string;
  subject: string;
  text: string;
  attachments: { filename: string; content: Buffer; contentType: string }[];
};

/** Pat has confirmed Send. A TEST job goes only to the test inbox. A real job goes to the PM, with the PDF attached. */
export async function deliverInvoiceEmail(input: {
  testJob: boolean;
  live?: boolean;
  pmEmail?: string;
  confirm: boolean;
  alreadySent: boolean;
  subject: string;
  text: string;
  pdf?: Uint8Array;
  filename: string;
  send: (message: InvoiceDelivery) => Promise<boolean>;
  companionPdf?: Uint8Array;
  companionFilename?: string;
}): Promise<{ sent: boolean; message: string; to: string }> {
  const who = invoiceSendTarget({ testJob: input.testJob, live: input.live === true, pmEmail: input.pmEmail ?? "" });
  if ("blocked" in who) return { sent: false, message: who.blocked, to: "" };
  if (input.testJob && (who.to !== invoiceTestRecipient || who.cc !== "")) return { sent: false, message: "Nothing was sent.", to: "" };
  if (!input.confirm) return { sent: false, message: "Confirm the send. Nothing was sent.", to: "" };
  if (input.alreadySent) return { sent: false, message: "This invoice was already sent. Nothing was sent again.", to: "" };
  if (!input.pdf || input.pdf.byteLength < 4) return { sent: false, message: "The invoice PDF is not ready. Nothing was sent.", to: "" };
  const attachments = [{ filename: input.filename, content: Buffer.from(input.pdf), contentType: "application/pdf" }];
  if (input.companionPdf && input.companionFilename) {
    attachments.push({ filename: input.companionFilename, content: Buffer.from(input.companionPdf), contentType: "application/pdf" });
  }
  const sent = await input.send({
    to: who.to,
    cc: who.cc,
    subject: input.subject,
    text: input.text,
    attachments,
  });
  const message = input.testJob
    ? "Sent to the test inbox only. The customer was not emailed."
    : `Sent to ${who.to}.`;
  return { sent, message: sent ? message : "The email was not sent.", to: who.to };
}

/** Isolated A8 send never calls a real transport. Production deliverInvoiceEmail stays unchanged. */
export async function deliverIsolatedA8InvoiceEmail(input: {
  enabled: boolean;
  send: (message: InvoiceDelivery) => Promise<boolean>;
}): Promise<{ sent: false; mocked: boolean; message: string }> {
  if (!input.enabled) return { sent: false, mocked: false, message: "Isolated A8 send is off. Nothing was sent." };
  void input.send;
  return { sent: false, mocked: true, message: "Mock transport only. Nothing was emailed." };
}

export function invoicePdfFileId(url: string): string {
  return /\/file\/d\/([A-Za-z0-9_-]+)/.exec(url)?.[1] ?? "";
}

export function invoicePdfName(number: string): string {
  const name = number.trim() || "tax-invoice";
  return name.toLowerCase().endsWith(".pdf") ? name : `${name}.pdf`;
}

export function isInvoiceMailVariant(value: unknown): value is InvoiceMailVariant {
  return value === "complete" || value === "non-complete";
}
