/**
 * Email drafts for the chase. Tenant SMS uses the approved templates in sms-templates.ts.
 */

import { firstName } from "@/lib/jobs-app/contact-groups";
import { smtpReplyHeader } from "@/lib/platform/gmail-ids";
import { fillSmsTemplate, smsTemplateById } from "@/lib/sms-templates";

export type ThreadDraft = {
  to: string;
  subject: string;
  inReplyTo: string;
  references: string;
  cc: string;
  body: string;
  sends: false;
};

function replySubject(subject: string): string {
  const trimmed = subject.trim();
  return trimmed.toLowerCase().startsWith("re:") ? trimmed : `Re: ${trimmed}`;
}

function signOff(brand: string): string {
  return `Kind regards,\n${brand.trim()}`;
}

function thread(input: { subject: string; threadId: string; pmEmail: string; to: string; body: string }): ThreadDraft {
  const subject = replySubject(input.subject);
  return {
    to: input.to.trim(),
    subject,
    inReplyTo: smtpReplyHeader(input.threadId),
    references: smtpReplyHeader(input.threadId),
    cc: input.pmEmail.trim(),
    body: input.body,
    sends: false,
  };
}

/** Contact 0 uses the first-visit template. Later contact steps use the follow-up template. */
export function tenantChaseSms(step: 1 | 2, input: { name: string; brand: string; address: string; agency?: string }): string {
  const template = smsTemplateById(step === 1 ? "first-visit" : "follow-up");
  return fillSmsTemplate(template?.english ?? "", {
    name: firstName(input.name),
    pmName: "",
    brand: input.brand,
    agency: input.agency ?? "",
    address: input.address,
    day: "",
    time: "",
    mins: "",
    reason: "",
    issue: "",
  });
}

/** Shown to Pat on the third emergency step. Never sent from the app. */
export function emergencyHelpDraft(input: { brand: string; address: string; pmEmail: string; subject: string; threadId: string }): ThreadDraft {
  return {
    to: input.pmEmail.trim(),
    subject: input.subject.trim() || `Help needed at ${input.address.trim()}`,
    inReplyTo: smtpReplyHeader(input.threadId),
    references: smtpReplyHeader(input.threadId),
    cc: "",
    body: `Hi,\n\nWe've been trying to reach someone by phone about the emergency at ${input.address.trim()} and haven't got through. Could you help us make contact?\n\nThanks, Pat - ${input.brand.trim()}`,
    sends: false,
  };
}

export function tenantChaseEmail(input: { name: string; brand: string; address: string; subject: string; threadId: string; pmEmail: string }): ThreadDraft {
  const name = input.name.trim() || "there";
  return thread({
    ...input,
    to: "",
    pmEmail: input.pmEmail,
    body: `Hi ${name},\n\nWe've tried to reach you about the repair at ${input.address.trim()}. Please reply with a time that suits, and we'll come by.\n\n${signOff(input.brand)}`,
  });
}

function whoAsked(agency: string): string {
  return agency.trim() || "The property manager";
}

export function landlordChaseSms(step: 1 | 2, input: { name: string; brand: string; address: string; agency?: string }): string {
  const name = input.name.trim() || "there";
  const asked = whoAsked(input.agency ?? "");
  if (step === 1) {
    return `Hi ${name}, it's Pat from ${input.brand}. ${asked} asked us to get in touch about the work at ${input.address}. When would be a convenient time for us to come by? No rush at all. Thanks.`;
  }
  return `Hi ${name}, Pat from ${input.brand} here. Just a gentle follow-up about the work at ${input.address}. A time that suits you is perfectly fine. Thanks.`;
}

export function landlordChaseEmail(input: { name: string; brand: string; address: string; agency?: string; subject: string; threadId: string; pmEmail: string; to: string }): ThreadDraft {
  const name = input.name.trim() || "there";
  const asked = whoAsked(input.agency ?? "");
  return thread({
    to: input.to,
    subject: input.subject,
    threadId: input.threadId,
    pmEmail: input.pmEmail,
    body: `Hi ${name},\n\n${asked} asked us to get in touch about the work at ${input.address.trim()}. We'd be glad to come by whenever is convenient for you. Just reply with a time that suits.\n\n${signOff(input.brand)}`,
  });
}

export function landlordUnreachableEmail(input: { name: string; phone: string; address: string; brand: string; subject: string; threadId: string; pmEmail: string }): ThreadDraft {
  const name = input.name.trim() || "the landlord";
  const phone = input.phone.trim();
  return thread({
    to: input.pmEmail,
    subject: input.subject,
    threadId: input.threadId,
    pmEmail: "",
    body: `Hi,\n\nWe haven't been able to reach the landlord for ${input.address.trim()} (${name}${phone ? `, ${phone}` : ""}). Could you please help us get in touch with them?\n\n${signOff(input.brand)}`,
  });
}

export function collectKeyEmail(input: { address: string; whenLabel: string; brand: string; subject: string; threadId: string; pmEmail: string; reschedule: boolean }): ThreadDraft {
  const when = input.whenLabel.trim();
  const body = input.reschedule
    ? `Hi,\n\nSorry, we need to change the key collection for ${input.address.trim()}. We'll come on ${when} instead. Please have the key ready.\n\n${signOff(input.brand)}`
    : `Hi,\n\nWe'll collect the key for ${input.address.trim()} on ${when}. Please have it ready.\n\n${signOff(input.brand)}`;
  return thread({ to: input.pmEmail, subject: input.subject, threadId: input.threadId, pmEmail: "", body });
}

export function keyReturnedEmail(input: { address: string; brand: string; subject: string; threadId: string; pmEmail: string }): ThreadDraft {
  return thread({
    to: input.pmEmail,
    subject: input.subject,
    threadId: input.threadId,
    pmEmail: "",
    body: `Hi,\n\nThe key for ${input.address.trim()} has been returned.\n\n${signOff(input.brand)}`,
  });
}
