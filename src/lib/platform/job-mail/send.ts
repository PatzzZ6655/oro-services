import { sendIntroFromCompany } from "@/lib/gmail";
import { loadJob, patchJob } from "@/lib/jobs-app/job-record";
import { cleanJobId } from "@/lib/jobs-app/webhooks";
import type { Business } from "@/lib/jobs-app/types";
import { melbourneIntroStamp } from "@/lib/platform/intro/plan";
import { notionDateProperty } from "@/lib/platform/notion-date";
import { jobIsTest, keptThreadId, planKeyPickupLetter, planNeighbourLetter } from "@/lib/platform/job-mail/letters";
import { withoutScreenshotNote } from "@/lib/jobs-app/tenant-text";

type Mail = typeof sendIntroFromCompany;

function rich(content: string): { rich_text: { type: "text"; text: { content: string } }[] } {
  const text = content.replace(/\u0000/g, "").trim().slice(0, 1900);
  if (!text) return { rich_text: [] };
  return { rich_text: [{ type: "text", text: { content: text } }] };
}

function plainFromHtml(html: string): string {
  return html.replace(/<br><br>/g, "\n\n").replace(/<br>/g, "\n").replace(/<[^>]+>/g, "").replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&amp;/g, "&");
}

export async function runNativeKeyPickup(input: {
  business: Business;
  jobId: string;
  pickupDate?: string;
  force?: boolean;
  fetchImpl?: typeof fetch;
  mail?: Mail;
}): Promise<{ ok: boolean; sent: boolean; skipped?: string; message: string }> {
  const loaded = await loadJob(input.business, input.jobId, input.fetchImpl);
  if (!loaded.ok) return { ok: false, sent: false, message: loaded.message };
  const job = loaded.job;
  const letter = planKeyPickupLetter({
    business: input.business,
    address: job.address,
    pmFirst: job.customer,
    pmEmail: job.pmEmail,
    pickupDate: input.pickupDate || job.keyPickupDate,
    alreadySent: job.keyEmailStatus.trim().toLowerCase() === "sent",
    force: input.force === true,
    testJob: jobIsTest({ phones: job.contacts.map((contact) => contact.phone), title: job.title, address: job.address }),
  });
  if (!letter.send && letter.reason === "already") return { ok: true, sent: false, skipped: "already", message: "The key email was already sent." };
  if (!letter.send) {
    await patchJob(job.jobId, {
      "Key Email Status": { select: { name: "no email" } },
      "Email Flag": rich("No PM email"),
    }, input.fetchImpl);
    return { ok: true, sent: false, skipped: "no-email", message: "No property manager email. Nothing was sent." };
  }
  const mailed = await (input.mail ?? sendIntroFromCompany)({
    to: letter.to,
    bcc: letter.bcc,
    subject: letter.subject,
    text: plainFromHtml(letter.html),
    html: letter.html,
    fromName: letter.fromName,
    alias: letter.alias,
    inReplyTo: job.emailThreadId ?? "",
    references: job.emailThreadId ?? "",
  });
  if (!mailed.sent) {
    await patchJob(job.jobId, {
      "Key Email Status": { select: { name: "failed" } },
      "Email Flag": rich("Key email failed"),
    }, input.fetchImpl);
    return { ok: false, sent: false, message: "The key email was not sent." };
  }
  const saved = await patchJob(job.jobId, {
    "Key Email Status": { select: { name: "sent" } },
    "Email Flag": { rich_text: [] },
    "Email Thread ID": rich(keptThreadId(job.emailThreadId ?? "", mailed.messageId)),
    "Email Msg ID": rich(keptThreadId(job.emailMsgId ?? "", mailed.messageId)),
  }, input.fetchImpl);
  if (!saved) return { ok: false, sent: true, message: "The email was sent, but the job was not updated." };
  return { ok: true, sent: true, message: "Key email sent." };
}

export async function runNativeNeighbourEmail(input: {
  business: Business;
  jobId: string;
  contactId: string;
  summary?: string;
  date?: string;
  impactLine?: string;
  fetchImpl?: typeof fetch;
  mail?: Mail;
}): Promise<{ ok: boolean; sent: boolean; skipped?: string; message: string }> {
  const loaded = await loadJob(input.business, input.jobId, input.fetchImpl);
  if (!loaded.ok) return { ok: false, sent: false, message: loaded.message };
  const job = loaded.job;
  const contactId = cleanJobId(input.contactId) ?? "";
  const contact = job.contacts.find((person) => person.pageId === contactId && person.role === "neighbour");
  const letter = planNeighbourLetter({
    business: input.business,
    address: job.address,
    summary: input.summary?.trim() || withoutScreenshotNote(job.description),
    date: input.date || job.scheduled,
    impactLine: input.impactLine ?? "",
    toName: contact?.name ?? "",
    toEmail: contact?.email ?? "",
    contacted: job.neighbour,
    testJob: jobIsTest({ phones: job.contacts.map((person) => person.phone), title: job.title, address: job.address }),
  });
  if (!letter.send) return { ok: true, sent: false, skipped: "no-email", message: "That neighbour has no email. Nothing was sent." };
  const mailed = await (input.mail ?? sendIntroFromCompany)({
    to: letter.to,
    bcc: letter.bcc,
    subject: letter.subject,
    text: plainFromHtml(letter.html),
    html: letter.html,
    fromName: letter.fromName,
    alias: letter.alias,
    inReplyTo: job.neighbourThreadId ?? "",
    references: job.neighbourThreadId ?? "",
  });
  if (!mailed.sent) return { ok: false, sent: false, message: "The neighbour email was not sent." };
  const saved = await patchJob(job.jobId, {
    "Neighbour Email Thread ID": rich(keptThreadId(job.neighbourThreadId ?? "", mailed.messageId)),
    "Neighbour Contacted": { select: { name: letter.contacted } },
    "Neighbour Contacted At": notionDateProperty({ start: melbourneIntroStamp(), timeZone: "Australia/Melbourne" }),
  }, input.fetchImpl);
  if (!saved) return { ok: false, sent: true, message: "The email was sent, but the job was not updated." };
  return { ok: true, sent: true, message: "Neighbour email sent." };
}
