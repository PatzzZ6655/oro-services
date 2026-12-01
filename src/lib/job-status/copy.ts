/**
 * English for the tenant chase and the landlord / key chase.
 * Pending Pat's approval. Landlord lines are not the tenant templates.
 */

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

function thread(input: { subject: string; threadId: string; pmEmail: string; to: string; body: string }): ThreadDraft {
  const subject = replySubject(input.subject);
  return {
    to: input.to.trim(),
    subject,
    inReplyTo: input.threadId.trim(),
    references: input.threadId.trim(),
    cc: input.pmEmail.trim(),
    body: input.body,
    sends: false,
  };
}

export function tenantChaseSms(step: 1 | 2, input: { name: string; brand: string; address: string; agency?: string }): string {
  const name = input.name.trim() || "there";
  if (step === 1) {
    const agency = input.agency?.trim() || "your property manager";
    return `Hi ${name}, Pat from ${input.brand} here. We've got a work order from ${agency} for ${input.address}. When suits you for us to come by? Happy to work around you, including after 5pm or weekends. Thanks!`;
  }
  return `Hi ${name}, Pat from ${input.brand} again. Just following up on the repair at ${input.address}. Sorry if I've called a few times. When's a good time to come by? Thanks!`;
}

export function tenantChaseEmail(input: { name: string; address: string; subject: string; threadId: string; pmEmail: string }): ThreadDraft {
  const name = input.name.trim() || "there";
  return thread({
    ...input,
    to: "",
    pmEmail: input.pmEmail,
    body: `Hi ${name},\n\nWe've tried to reach you about the repair at ${input.address.trim()}. Please reply with a time that suits, and we'll come by.\n\nKind regards,`,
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
    body: `Hi ${name},\n\n${asked} asked us to get in touch about the work at ${input.address.trim()}. We'd be glad to come by whenever is convenient for you. Just reply with a time that suits.\n\nKind regards,\n${input.brand.trim()}`,
  });
}

export function landlordUnreachableEmail(input: { name: string; phone: string; address: string; subject: string; threadId: string; pmEmail: string }): ThreadDraft {
  const name = input.name.trim() || "the landlord";
  const phone = input.phone.trim();
  return thread({
    to: input.pmEmail,
    subject: input.subject,
    threadId: input.threadId,
    pmEmail: "",
    body: `Hi,\n\nWe haven't been able to reach the landlord for ${input.address.trim()} (${name}${phone ? `, ${phone}` : ""}). Could you please help us get in touch with them?\n\nKind regards,`,
  });
}

export function collectKeyEmail(input: { address: string; whenLabel: string; subject: string; threadId: string; pmEmail: string; reschedule: boolean }): ThreadDraft {
  const when = input.whenLabel.trim();
  const body = input.reschedule
    ? `Hi,\n\nSorry, we need to change the key collection for ${input.address.trim()}. We'll come on ${when} instead. Please have the key ready.\n\nKind regards,`
    : `Hi,\n\nWe'll collect the key for ${input.address.trim()} on ${when}. Please have it ready.\n\nKind regards,`;
  return thread({ to: input.pmEmail, subject: input.subject, threadId: input.threadId, pmEmail: "", body });
}

export function keyReturnedEmail(input: { address: string; subject: string; threadId: string; pmEmail: string }): ThreadDraft {
  return thread({
    to: input.pmEmail,
    subject: input.subject,
    threadId: input.threadId,
    pmEmail: "",
    body: `Hi,\n\nThe key for ${input.address.trim()} has been returned.\n\nKind regards,`,
  });
}
