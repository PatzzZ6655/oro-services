import nodemailer from "nodemailer";
import { emailBodyHtml, mailCompany } from "@/lib/email-signature";

export type GmailAttachment = {
  filename: string;
  content: Buffer;
  contentType: string;
};

export function gmailCredentials(): { user: string; pass: string } | undefined {
  const user = process.env.GMAIL_USER?.trim() ?? "";
  const pass = process.env.GMAIL_APP_PASSWORD?.replace(/\s+/g, "") ?? "";
  if (!user.includes("@") || pass.length < 16) return undefined;
  return { user, pass };
}

export async function sendGmailMessage(message: {
  to: string | string[];
  cc?: string;
  bcc?: string;
  replyTo?: string;
  inReplyTo?: string;
  references?: string;
  subject: string;
  text: string;
  html?: string;
  attachments?: GmailAttachment[];
  from?: { name: string; address: string };
}): Promise<boolean> {
  return (await sendGmailResult(message)).sent;
}

/** Same mailbox as sendGmailMessage, plus the message id when Gmail accepted it. */
export async function sendGmailResult(message: {
  to: string | string[];
  cc?: string;
  bcc?: string;
  replyTo?: string;
  inReplyTo?: string;
  references?: string;
  subject: string;
  text: string;
  html?: string;
  attachments?: GmailAttachment[];
  from?: { name: string; address: string };
}): Promise<{ sent: boolean; messageId: string }> {
  const auth = gmailCredentials();
  if (!auth) return { sent: false, messageId: "" };

  const fromName = message.from?.name.replace(/[\r\n]+/g, " ").trim() || process.env.MAIL_FROM_NAME?.replace(/[\r\n]+/g, " ").trim() || "ORO Services";
  const fromAddress = message.from?.address.trim() || auth.user;
  const transporter = nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth,
    connectionTimeout: 10_000,
    socketTimeout: 20_000,
  });

  try {
    const sent = await transporter.sendMail({
      from: { name: fromName, address: fromAddress },
      to: message.to,
      cc: message.cc || undefined,
      bcc: message.bcc || undefined,
      replyTo: message.replyTo,
      inReplyTo: message.inReplyTo || undefined,
      references: message.references || undefined,
      subject: message.subject.replace(/[\r\n]+/g, " ").slice(0, 180),
      text: message.text,
      ...(message.html?.trim() ? { html: message.html } : {}),
      attachments: message.attachments?.map((attachment) => ({
        filename: attachment.filename,
        content: attachment.content,
        contentType: attachment.contentType,
      })),
    });
    return { sent: true, messageId: typeof sent.messageId === "string" ? sent.messageId : "" };
  } finally {
    transporter.close();
  }
}

/**
 * Report copies use the company name. Gmail is asked to send as the company
 * alias. If that address is not an alias on the mailbox, the same message is
 * sent from the mailbox itself, still with the company name and reply-to.
 */
export async function sendCompanyReport(message: {
  to: string | string[];
  replyTo: string;
  subject: string;
  text: string;
  attachments?: GmailAttachment[];
  fromName: string;
  alias: string;
}): Promise<boolean> {
  const auth = gmailCredentials();
  if (!auth) return false;
  const fromName = message.fromName.replace(/[\r\n]+/g, " ").trim();
  const alias = message.alias.trim().toLowerCase();
  const company = /emporo|emoro/i.test(fromName) ? mailCompany(fromName) : "";
  const payload = {
    to: message.to,
    replyTo: message.replyTo,
    subject: message.subject,
    text: message.text,
    ...(company ? { html: emailBodyHtml(message.text, company) } : {}),
    attachments: message.attachments,
  };
  if (alias.includes("@") && alias !== auth.user.toLowerCase()) {
    const asAlias = await deliverMail(auth, payload, { name: fromName, address: alias });
    if (asAlias) return true;
  }
  return deliverMail(auth, payload, { name: fromName, address: auth.user });
}

async function deliverMail(
  auth: { user: string; pass: string },
  message: {
    to: string | string[];
    replyTo?: string;
    subject: string;
    text: string;
    html?: string;
    attachments?: GmailAttachment[];
  },
  from: { name: string; address: string },
): Promise<boolean> {
  const transporter = nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth,
    connectionTimeout: 10_000,
    socketTimeout: 20_000,
  });
  try {
    await transporter.sendMail({
      from,
      to: message.to,
      replyTo: message.replyTo,
      subject: message.subject.replace(/[\r\n]+/g, " ").slice(0, 180),
      text: message.text,
      ...(message.html?.trim() ? { html: message.html } : {}),
      attachments: message.attachments?.map((attachment) => ({
        filename: attachment.filename,
        content: attachment.content,
        contentType: attachment.contentType,
      })),
    });
    return true;
  } catch {
    return false;
  } finally {
    transporter.close();
  }
}

/** Sends as the company alias. A failed alias is not retried from another mailbox. */
export async function sendIntroFromCompany(message: {
  to: string;
  bcc?: string;
  subject: string;
  text: string;
  html: string;
  fromName: string;
  alias: string;
  inReplyTo?: string;
  references?: string;
}): Promise<{ sent: boolean; messageId: string }> {
  const auth = gmailCredentials();
  const alias = message.alias.trim().toLowerCase();
  if (!auth || !alias.includes("@")) return { sent: false, messageId: "" };
  const transporter = nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth,
    connectionTimeout: 10_000,
    socketTimeout: 20_000,
  });
  try {
    const sent = await transporter.sendMail({
      from: { name: message.fromName.replace(/[\r\n]+/g, " ").trim(), address: alias },
      to: message.to,
      bcc: message.bcc || undefined,
      subject: message.subject.replace(/[\r\n]+/g, " ").slice(0, 200),
      text: message.text,
      html: message.html,
      inReplyTo: message.inReplyTo || undefined,
      references: message.references || undefined,
    });
    return { sent: true, messageId: typeof sent.messageId === "string" ? sent.messageId : "" };
  } catch {
    return { sent: false, messageId: "" };
  } finally {
    transporter.close();
  }
}
