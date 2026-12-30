import { firstName } from "@/lib/jobs-app/contact-groups";
import { formatWorkList, workListLines } from "@/lib/jobs-app/tenant-text";
import { companyLabel, hidePlaceholderTenant } from "@/lib/platform/workbench/job-facade";
import type { IntelligenceDraft, RuleEvaluation } from "@/lib/platform/workbench/intelligence/types";
import type { JobCoreRecord } from "@/lib/platform/workbench/types";
import { smsAgencyName } from "@/lib/sms-reply-tenants";

const numberedMarker = /(?:^|\n)\s*\d+[.)]\s+/;

export function formatDraftWorkItems(items: readonly string[]): string {
  return formatWorkList(items.join("\n"));
}

export function draftUsesNumberedList(text: string): boolean {
  return numberedMarker.test(text);
}

export function tenantGreetingName(job: JobCoreRecord): string {
  if (hidePlaceholderTenant(job.tenantName, job.tenantPhone)) return "";
  return firstName(job.tenantName);
}

export function agencyCompanyName(agency: string | undefined, job: JobCoreRecord): string {
  const named = smsAgencyName(agency ?? "");
  if (named) return named;
  return companyLabel(job.business);
}

function workBlock(items: readonly string[] | undefined): string {
  const lines = workListLines((items ?? []).join("\n"));
  if (lines.length === 0) return "";
  return lines.join("\n");
}

function softSms(input: {
  first: string;
  brand: string;
  agency: string;
  address: string;
  work: string;
  unverified: boolean;
  needsConfirmation: boolean;
}): string {
  const hi = input.first ? `Hi ${input.first},` : "Hi tenant,";
  const agencyBit = input.agency ? ` from ${input.agency}` : "";
  if (input.needsConfirmation) {
    return `${hi} Pat from ${input.brand} here. Just checking the latest details for the work at ${input.address}${agencyBit}. No rush — reply when it suits you. Thanks!`;
  }
  if (input.unverified) {
    return `${hi} Pat from ${input.brand} here. I wanted to confirm a time that suits you for the work at ${input.address}${agencyBit}. Happy to work around you. Thanks!`;
  }
  const workBit = input.work && !input.work.includes("\n") ? ` about ${input.work}` : "";
  return `${hi} Pat from ${input.brand} here. Just following up${workBit} at ${input.address}${agencyBit}. When's a good time to come by? Thanks!`;
}

function emailBody(input: {
  agency: string;
  address: string;
  work: string;
  officialStatus: string;
  needsConfirmation: boolean;
  unverified: boolean;
}): string {
  const greeting = "Hi,";
  const work = input.work ? `\n\n${input.work}` : "";
  if (input.needsConfirmation) {
    return `${greeting}\n\nCould you please confirm the latest request for ${input.address}? The platform status is still ${input.officialStatus}.${work}\n\nKind regards,\n${input.agency}`;
  }
  if (input.unverified) {
    return `${greeting}\n\nAn email mentioned a booking for ${input.address}, and we have not matched a calendar visit yet. Could you please confirm the time?${work}\n\nKind regards,\n${input.agency}`;
  }
  return `${greeting}\n\nCould you please confirm the next step for ${input.address}? The current platform status is ${input.officialStatus}.${work}\n\nKind regards,\n${input.agency}`;
}

/** Draft-only copy. Nothing here sends email or SMS. */
export function buildIntelligenceDraft(input: {
  job: JobCoreRecord;
  rules: RuleEvaluation;
  agencyName?: string;
  workItems?: readonly string[];
}): IntelligenceDraft | undefined {
  if (input.rules.closed) return undefined;
  if (/^Intro sent; access\/booking not verified|^Latest matched email includes a quotation/i.test(input.rules.currentBlocker)) return undefined;
  const brand = companyLabel(input.job.business);
  const agency = agencyCompanyName(input.agencyName, input.job);
  const first = tenantGreetingName(input.job);
  const work = workBlock(input.workItems);
  const hideTenant = hidePlaceholderTenant(input.job.tenantName, input.job.tenantPhone);
  const preferSms = !hideTenant && Boolean(input.job.tenantPhone.trim()) && /contacting|time confirming/i.test(input.job.status);

  if (preferSms) {
    const body = softSms({
      first,
      brand,
      agency: smsAgencyName(input.agencyName ?? ""),
      address: input.job.address.trim(),
      work,
      unverified: input.rules.bookingUnverified,
      needsConfirmation: input.rules.needsConfirmation,
    });
    return {
      kind: "sms_draft",
      to: input.job.tenantPhone.trim(),
      subject: "",
      body,
      workItems: workListLines((input.workItems ?? []).join("\n")),
      sends: false,
      manualTap: true,
    };
  }

  const body = emailBody({
    agency,
    address: input.job.address.trim(),
    work,
    officialStatus: input.rules.officialStatus,
    needsConfirmation: input.rules.needsConfirmation,
    unverified: input.rules.bookingUnverified,
  });
  return {
    kind: "email_draft",
    to: input.job.tenantEmail?.trim() ?? "",
    subject: `Re: ${input.job.address.trim() || input.job.jobId}`,
    body,
    workItems: workListLines((input.workItems ?? []).join("\n")),
    sends: false,
    manualTap: false,
  };
}

export function sanitizeDraftText(text: string, job: JobCoreRecord, agencyName?: string): string {
  let next = text.replace(/\u0000/g, "").trim();
  const surname = job.tenantName.trim().split(/\s+/).slice(1).join(" ");
  const first = tenantGreetingName(job);
  if (surname && first) {
    next = next.replace(new RegExp(`\\b${surname.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "gi"), "").replace(/\s{2,}/g, " ");
  }
  const rawAgency = (agencyName ?? "").trim();
  const company = smsAgencyName(rawAgency);
  if (rawAgency && company && rawAgency !== company) {
    next = next.split(rawAgency).join(company);
  }
  next = next.replace(/(?:^|\n)\s*\d+[.)]\s+/g, (match) => match.replace(/\d+[.)]\s+/, "• "));
  return next.trim();
}
