import { introEmailAddress } from "@/lib/jobs-app/intro-email";
import { normalizePhone } from "@/lib/jobs-app/phones";
import { thankYouVoucherSentence } from "@/lib/jobs-app/sms";
import { formatTenantSms } from "@/lib/jobs-app/sms-layout";
import { fillSmsTemplate } from "@/lib/sms-templates";
import { leaveBrand, leaveSms, leaveVoucherCode, leaveVoucherExpiryText } from "@/lib/platform/leave/sms-text";
import type { Business } from "@/lib/jobs-app/types";

export type ContactKind = "vacant" | "tenant" | "owner";
export type CompletionChannel = "email" | "sms";

export type SituationContact = {
  name?: string;
  phone?: string;
  email?: string;
  role?: string;
  phoneMuted?: boolean;
  emailMuted?: boolean;
};

export type CompletionTarget = {
  kind: ContactKind;
  name: string;
  phone: string;
  email: string;
};

/** Vacant wins. Landlord / owner is Owner direct. Everything else is Tenant. */
export function contactKind(input: { vacant?: boolean; access?: string; contactParty?: string }): ContactKind {
  if (input.vacant === true || input.access === "vacant") return "vacant";
  const party = (input.contactParty ?? input.access ?? "").trim().toLowerCase();
  if (party === "landlord" || party === "owner") return "owner";
  return "tenant";
}

export function contactKindLabel(kind: ContactKind): string {
  if (kind === "vacant") return "Vacant";
  if (kind === "owner") return "Owner direct";
  return "Tenant";
}

export function liveEmail(email: string | undefined, muted?: boolean): string {
  if (muted) return "";
  return introEmailAddress(email ?? "") ?? "";
}

export function livePhone(phone: string | undefined, muted?: boolean): string {
  if (muted) return "";
  return normalizePhone(phone ?? "") ?? "";
}

/** Email when a valid non-muted address exists. Vacant has no tenant email, so it stays SMS. */
export function completionChannel(input: { kind: ContactKind; email?: string; emailMuted?: boolean }): CompletionChannel {
  if (input.kind === "vacant") return "sms";
  return liveEmail(input.email, input.emailMuted) ? "email" : "sms";
}

function roleOf(contact: SituationContact): string {
  return (contact.role ?? "").trim().toLowerCase();
}

function named(contact: SituationContact | undefined, kind: ContactKind): CompletionTarget {
  return {
    kind,
    name: contact?.name?.trim() ?? "",
    phone: livePhone(contact?.phone, contact?.phoneMuted),
    email: liveEmail(contact?.email, contact?.emailMuted),
  };
}

/** The person this completion is for. Neighbour is never chosen here. */
export function completionTarget(input: {
  kind: ContactKind;
  contacts: readonly SituationContact[];
  pmName?: string;
  pmPhone?: string;
  pmEmail?: string;
}): CompletionTarget {
  if (input.kind === "vacant") {
    return {
      kind: "vacant",
      name: (input.pmName ?? "").trim(),
      phone: livePhone(input.pmPhone),
      email: "",
    };
  }
  if (input.kind === "owner") {
    const owner = input.contacts.find((contact) => roleOf(contact) === "owner")
      ?? input.contacts.find((contact) => roleOf(contact) === "tenant" || roleOf(contact) === "");
    return named(owner, "owner");
  }
  const tenant = input.contacts.find((contact) => roleOf(contact) === "tenant" || roleOf(contact) === "");
  return named(tenant, "tenant");
}

/** Neighbour is part of completion only when New Job ticked Neighbour involved. */
export function completionNeighbour(input: {
  neighbourTicked: boolean;
  contacts: readonly SituationContact[];
}): CompletionTarget | null {
  if (!input.neighbourTicked) return null;
  const neighbour = input.contacts.find((contact) => roleOf(contact) === "neighbour");
  if (!neighbour) return null;
  return named(neighbour, "tenant");
}

export function completionSms(input: {
  kind: ContactKind;
  name: string;
  business: Business;
  address: string;
  jobId: string;
  includeVoucher: boolean;
  includeReview: boolean;
  reviewLink?: string;
  now?: Date;
}): string {
  const brand = leaveBrand(input.business);
  if (input.kind === "vacant") {
    return fillSmsTemplate(
      "Hi [PM Name], the job at [Address] is complete and the keys are back at your office. Thanks, Pat – [Brand]",
      { name: "", pmName: input.name, brand, agency: "", address: input.address, day: "", time: "", mins: "", reason: "", issue: "" },
    );
  }
  const code = input.includeVoucher ? leaveVoucherCode(input.business, input.jobId) : "";
  const voucher = code ? thankYouVoucherSentence(code, leaveVoucherExpiryText(input.now)) : "";
  return leaveSms({
    name: input.name,
    brand,
    address: input.address,
    outcome: "complete",
    reviewLink: input.includeReview ? (input.reviewLink ?? "") : "",
    voucher,
  });
}

export function completionEmailBody(input: {
  kind: ContactKind;
  name: string;
  business: Business;
  address: string;
  includeVoucher: boolean;
  includeReview: boolean;
  reviewLink?: string;
  voucherSentence?: string;
}): string {
  const brand = leaveBrand(input.business);
  const who = input.name.trim().split(/\s+/)[0] || "there";
  const lines = input.kind === "vacant"
    ? [`Hi there,`, "", `The works at ${input.address} are now complete. We will return the keys to your office as soon as possible. Thanks for your help.`]
    : [`Hi ${who},`, "", `The works at ${input.address} are now complete. Thank you very much for your patience and cooperation.`];
  if (input.includeReview && (input.reviewLink ?? "").trim()) {
    lines.push("", "If you were happy with our work, we'd really appreciate a review:", input.reviewLink!.trim());
  }
  if (input.includeVoucher && (input.voucherSentence ?? "").trim()) {
    lines.push("", input.voucherSentence!.trim());
  }
  lines.push("", "Kind regards,", brand);
  return lines.join("\n");
}

export type CompletionPlan = {
  kind: ContactKind;
  label: string;
  channel: CompletionChannel;
  target: CompletionTarget;
  neighbour: CompletionTarget | null;
  sms: string;
  email: string;
  subject: string;
};

export function planCompletion(input: {
  kind: ContactKind;
  business: Business;
  address: string;
  jobId: string;
  contacts: readonly SituationContact[];
  neighbourTicked: boolean;
  pmName?: string;
  pmPhone?: string;
  pmEmail?: string;
  includeVoucher: boolean;
  includeReview: boolean;
  reviewLink?: string;
  now?: Date;
}): CompletionPlan {
  const target = completionTarget(input);
  const channel = completionChannel({ kind: input.kind, email: target.email });
  const voucher = input.includeVoucher ? thankYouVoucherSentence(leaveVoucherCode(input.business, input.jobId), leaveVoucherExpiryText(input.now)) : "";
  return {
    kind: input.kind,
    label: contactKindLabel(input.kind),
    channel,
    target,
    neighbour: completionNeighbour({ neighbourTicked: input.neighbourTicked, contacts: input.contacts }),
    sms: completionSms({
      kind: input.kind,
      name: target.name,
      business: input.business,
      address: input.address,
      jobId: input.jobId,
      includeVoucher: input.includeVoucher,
      includeReview: input.includeReview,
      reviewLink: input.reviewLink,
      now: input.now,
    }),
    email: completionEmailBody({
      kind: input.kind,
      name: target.name,
      business: input.business,
      address: input.address,
      includeVoucher: input.includeVoucher,
      includeReview: input.includeReview,
      reviewLink: input.reviewLink,
      voucherSentence: voucher,
    }),
    subject: `Repair Request At ${input.address} – ${leaveBrand(input.business)}`,
  };
}
