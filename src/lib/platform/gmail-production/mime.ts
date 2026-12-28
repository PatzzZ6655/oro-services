import { createHash } from "node:crypto";
import { EMAIL_OUTBOX_REF_HEADER } from "@/lib/platform/outbox/types";
import { sha256PdfBytes } from "@/lib/platform/invoices/native-v4-exported-pdf";

export type ProductionMimeAttachment = {
  filename: string;
  contentType: "application/pdf";
  content: Buffer;
  sha256: string;
  byteSize: number;
};

export type ProductionMimeMessage = {
  from: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  text: string;
  rfcMessageId: string;
  reconciliationRef: string;
  attachments: readonly ProductionMimeAttachment[];
};

function sha256Text(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function bodySha256(text: string): string {
  return sha256Text(text);
}

function headerSafe(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function encodeSubject(value: string): string {
  const safe = headerSafe(value).slice(0, 180);
  if (/^[\x20-\x7E]*$/.test(safe)) return safe;
  return `=?UTF-8?B?${Buffer.from(safe, "utf8").toString("base64")}?=`;
}

function wrapBase64(value: string): string {
  return value.replace(/.{1,76}/g, (line) => `${line}\r\n`).trimEnd();
}

export function verifyAttachmentBytes(attachment: ProductionMimeAttachment): { ok: true } | { ok: false; reason: string } {
  if (attachment.content.byteLength !== attachment.byteSize) {
    return { ok: false, reason: "attachment_size_mismatch" };
  }
  if (sha256PdfBytes(attachment.content) !== attachment.sha256) {
    return { ok: false, reason: "attachment_hash_mismatch" };
  }
  if (attachment.byteSize < 4) return { ok: false, reason: "attachment_empty" };
  return { ok: true };
}

export function buildProductionMime(message: ProductionMimeMessage): { ok: true; raw: string; rfc822: Buffer } | { ok: false; reason: string } {
  if (!message.reconciliationRef.trim()) return { ok: false, reason: "reconciliation_ref_required" };
  if (!message.from.trim() || !message.to.trim() || !message.subject.trim()) {
    return { ok: false, reason: "envelope_required" };
  }
  if (message.attachments.length < 1) return { ok: false, reason: "attachment_required" };
  for (const attachment of message.attachments) {
    const verified = verifyAttachmentBytes(attachment);
    if (!verified.ok) return verified;
  }
  const boundary = `oro_prod_${createHash("sha256").update(message.reconciliationRef).digest("hex").slice(0, 24)}`;
  const headers = [
    "MIME-Version: 1.0",
    `From: ${headerSafe(message.from)}`,
    `To: ${headerSafe(message.to)}`,
    message.cc?.trim() ? `Cc: ${headerSafe(message.cc)}` : "",
    message.bcc?.trim() ? `Bcc: ${headerSafe(message.bcc)}` : "",
    `Subject: ${encodeSubject(message.subject)}`,
    message.rfcMessageId.trim() ? `Message-ID: ${headerSafe(message.rfcMessageId)}` : "",
    `${EMAIL_OUTBOX_REF_HEADER}: ${headerSafe(message.reconciliationRef)}`,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
  ].filter(Boolean);
  const parts = [
    `--${boundary}`,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    message.text.replace(/\r?\n/g, "\r\n"),
  ];
  for (const attachment of message.attachments) {
    parts.push(
      `--${boundary}`,
      `Content-Type: ${attachment.contentType}; name="${headerSafe(attachment.filename)}"; size=${attachment.byteSize}`,
      "Content-Transfer-Encoding: base64",
      `Content-Disposition: attachment; filename="${headerSafe(attachment.filename)}"; size=${attachment.byteSize}`,
      `X-ORO-Attachment-SHA256: ${attachment.sha256}`,
      "",
      wrapBase64(attachment.content.toString("base64")),
    );
  }
  parts.push(`--${boundary}--`, "");
  const rfc822 = Buffer.from(`${headers.join("\r\n")}\r\n\r\n${parts.join("\r\n")}`, "utf8");
  const raw = rfc822.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  return { ok: true, raw, rfc822 };
}
