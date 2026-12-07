import { invoiceRecipient, invoiceTestRecipient, type InvoiceMailVariant } from "@/lib/platform/billing/invoice-mail";

export type InvoiceDelivery = {
  to: string;
  subject: string;
  text: string;
  attachments: { filename: string; content: Buffer; contentType: string }[];
};

/** Pat has confirmed Send. A real job is refused. A TEST job goes only to the test inbox, once. */
export async function deliverInvoiceEmail(input: {
  testJob: boolean;
  confirm: boolean;
  alreadySent: boolean;
  subject: string;
  text: string;
  pdf?: Uint8Array;
  filename: string;
  send: (message: InvoiceDelivery) => Promise<boolean>;
}): Promise<{ sent: boolean; message: string; to: string }> {
  const who = invoiceRecipient(input.testJob);
  if ("blocked" in who) return { sent: false, message: who.blocked, to: "" };
  if (who.to !== invoiceTestRecipient) return { sent: false, message: "Nothing was sent.", to: "" };
  if (!input.confirm) return { sent: false, message: "Confirm the send. Nothing was sent.", to: "" };
  if (input.alreadySent) return { sent: false, message: "This invoice was already sent. Nothing was sent again.", to: "" };
  if (!input.pdf || input.pdf.byteLength < 4) return { sent: false, message: "The invoice PDF is not ready. Nothing was sent.", to: "" };
  const sent = await input.send({
    to: who.to,
    subject: input.subject,
    text: input.text,
    attachments: [{ filename: input.filename, content: Buffer.from(input.pdf), contentType: "application/pdf" }],
  });
  return {
    sent,
    message: sent ? "Sent to the test inbox only. The customer was not emailed." : "The email was not sent.",
    to: who.to,
  };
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
