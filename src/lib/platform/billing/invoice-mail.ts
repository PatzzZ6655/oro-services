import { emailBodyHtml, type MailCompany } from "@/lib/email-signature";
import { companySignOff, quoteTestRecipient, type QuoteCompany } from "@/lib/platform/billing/quote-mail";

export const invoiceTestRecipient = quoteTestRecipient;

export type InvoiceMailVariant = "complete" | "non-complete";

export type InvoiceMailModule = "additional" | "photos" | "issues" | "custom" | "completed" | "outstanding" | "gallery";

export type InvoiceMailTicks = Record<InvoiceMailModule, { on: boolean; text: string }>;

const emoroSignature = ["--", "Emoro Building Pty Ltd", "Phone: 0430 016 655", "Email: info.emoro@orosvc.com", "ABN: 36 695 596 019"].join("\n");
const emporoSignature = ["--", "Emporo Plumbing Pty Ltd", "Phone: 0430 016 655", "Email: info.emporo@orosvc.com", "ABN: 63 695 532 944"].join("\n");

export function invoiceSignature(company: QuoteCompany): string {
  return company === "emporo" ? emporoSignature : emoroSignature;
}

export function invoiceFirstName(name: string): string {
  const word = name.trim().split(/\s+/)[0]?.replace(/[^A-Za-z'-]/g, "") ?? "";
  return word || "Customer";
}

const invoicePlaceholderNames = new Set(["unknown", "unknow", "unknown pm", "vacant", "n/a"]);

/** A missing or placeholder property manager is greeted as the team. A real name stays the first word. */
export function invoiceGreetingName(name: string): string {
  const trimmed = name.trim().replace(/\s+/g, " ");
  if (!trimmed || invoicePlaceholderNames.has(trimmed.toLowerCase())) return "Team";
  const first = invoiceFirstName(trimmed);
  if (invoicePlaceholderNames.has(first.toLowerCase())) return "Team";
  return first;
}

export function invoiceMailDate(iso: string, now = new Date()): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  if (match) return `${match[3]}/${match[2]}/${match[1]}`;
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Australia/Melbourne", day: "2-digit", month: "2-digit", year: "numeric" }).format(now);
}

/** Deposit and Stage 1 have their own text. Stage 2, Final, and General keep the Complete toggle. */
export function invoiceShowsCompleteToggle(type: string): boolean {
  return type !== "deposit" && type !== "stage1";
}

export function invoiceMailSubject(input: { address: string; date: string; company: string; type?: string }): string {
  const address = input.address.replace(/\s+/g, " ").trim() || "the property";
  const company = input.company.replace(/\s+/g, " ").trim() || "Emoro Building";
  const prefix = input.type === "deposit" ? "Progress Invoice" : input.type === "stage1" ? "Stage 1 Tax Invoice" : "Tax Invoice";
  return `${prefix} for Job ${address}_${input.date}_${company}`;
}

export function invoiceMailDefaults(variant: InvoiceMailVariant): InvoiceMailTicks {
  const additional = variant === "complete"
    ? "Additional minor items carried out are detailed in the attached invoice."
    : "Any additional minor items undertaken are detailed in the attached invoice.";
  const issues = variant === "complete"
    ? "During the works, we noted the following issues:\nPlease let us know if you would like us to investigate or address these items."
    : "During the works, we also noted the following issues:\nPlease let us know if you would like us to investigate or address these matters.";
  return {
    additional: { on: false, text: additional },
    photos: { on: false, text: "Site photos have also been included for your reference." },
    issues: { on: false, text: issues },
    custom: { on: false, text: "" },
    completed: { on: false, text: "The following items have been completed:" },
    outstanding: { on: false, text: "The following items retain outstanding:" },
    gallery: { on: false, text: invoiceGalleryLine("") },
  };
}

function line(ticks: InvoiceMailTicks, key: InvoiceMailModule): string {
  if (!ticks[key].on) return "";
  return ticks[key].text.replace(/[ \t]+\n/g, "\n").trim();
}

const depositBody = [
  "I hope this email finds you well.",
  "",
  "Please find attached the initial deposit tax invoice to confirm the booking and secure our team's schedule. We would really appreciate it if you could kindly arrange the payment when convenient.",
  "",
  "Once payment is processed, our team will officially kick off the project. If you have any questions at all about the invoice or the upcoming schedule, please don't hesitate to reach out.",
  "",
  "Thank you so much for your support and cooperation!",
].join("\n");

const stageBody = [
  "Please find attached our tax invoice for the works on this stage.",
  "",
  "The works for this stage have been carried out. Remaining works will follow.",
].join("\n");

function signed(company: QuoteCompany, parts: string[]): string {
  return [
    ...parts,
    "Kind regards,",
    "Patrick Z",
    "",
    "",
    invoiceSignature(company),
  ].join("\n");
}

/** The review text. Unticked modules are left out. Nothing is sent. */
export function buildInvoiceEmail(input: {
  company: QuoteCompany;
  variant: InvoiceMailVariant;
  greetingName: string;
  address: string;
  date: string;
  ticks: InvoiceMailTicks;
  type?: string;
  includePlumbingReport?: boolean;
}): { subject: string; text: string; to: string } {
  const name = invoiceGreetingName(input.greetingName);
  const type = input.type || "general";
  const subject = invoiceMailSubject({ address: input.address, date: input.date, company: companySignOff(input.company), type });
  const optional = (input.variant === "non-complete"
    ? [line(input.ticks, "completed"), line(input.ticks, "outstanding"), line(input.ticks, "additional"), line(input.ticks, "photos"), line(input.ticks, "issues"), line(input.ticks, "custom"), line(input.ticks, "gallery")]
    : [line(input.ticks, "additional"), line(input.ticks, "photos"), line(input.ticks, "issues"), line(input.ticks, "completed"), line(input.ticks, "outstanding"), line(input.ticks, "custom"), line(input.ticks, "gallery")])
    .filter(Boolean);
  const extras = optional.flatMap((part) => [part, ""]);
  if (type === "deposit") {
    return {
      subject,
      to: invoiceTestRecipient,
      text: signed(input.company, [`Dear ${name},`, "", depositBody, "", ...extras]),
    };
  }
  if (type === "stage1") {
    return {
      subject,
      to: invoiceTestRecipient,
      text: signed(input.company, [
        `Dear ${name},`,
        "",
        stageBody,
        "",
        ...extras,
        "Should you require any further information, please do not hesitate to contact us.",
        "",
      ]),
    };
  }
  const status = input.includePlumbingReport && type==="general" ? "The attached report records the findings, work completed and any recommended further action." : input.variant === "complete"
    ? "All requested works have been completed."
    : "Please note that not all requested works were able to be completed during this visit.";
  const returning = input.variant === "non-complete" && !input.includePlumbingReport
    ? "We will contact you/tenant shortly to arrange a suitable time to return and complete the remaining works."
    : "";
  const closing = input.variant === "complete"
    ? "Should you require any further information or if you feel anything needs amendment, please do not hesitate to contact us."
    : "Should you require any further information, please do not hesitate to contact us.";
  const open = input.variant === "non-complete"
    ? [line(input.ticks, "completed"), line(input.ticks, "outstanding"), returning, line(input.ticks, "additional"), line(input.ticks, "photos"), line(input.ticks, "issues"), line(input.ticks, "custom"), line(input.ticks, "gallery")]
    : optional;
  return {
    subject,
    to: invoiceTestRecipient,
    text: signed(input.company, [
      `Dear ${name},`,
      "",
      input.includePlumbingReport && type === "general" ? "Please find attached our tax invoice and service report for the above-mentioned works." : "Please find attached our tax invoice for the above-mentioned works.",
      "",
      status,
      "",
      ...open.filter(Boolean).flatMap((part) => [part, ""]),
      closing,
      "",
    ]),
  };
}

/** Patrick Z stays on the next line. The logo block sits a little below the name. */
export function invoiceBodyHtml(plain: string, company: MailCompany): string {
  const html = emailBodyHtml(plain, company);
  return html.replace(
    `<p style="margin:0 0 16px">Kind regards,<br>Patrick Z</p>`,
    `<p style="margin:0 0 28px">Kind regards,<br>Patrick Z</p>`,
  );
}

export const invoiceGalleryLead = "You can access the full photo gallery via this link:";
export const invoiceGalleryMissing = "This job has no photo gallery yet.";

/** The gallery sentence. A blank URL leaves the line editable and does not invent a link. */
export function invoiceGalleryLine(url: string): string {
  const link = url.trim();
  return link.startsWith("https://") ? `${invoiceGalleryLead} ${link}` : invoiceGalleryLead;
}

export function invoiceSentSeen(value: unknown): boolean {
  return value === true || value === "t" || value === "true";
}

/** Melbourne clock, for example 7 Dec 13:53. */
export function invoiceSentLabel(value: string | Date | null | undefined): string {
  const date = value instanceof Date ? value : new Date(typeof value === "string" ? value : "");
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Melbourne",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  const clock = `${pick("hour")}:${pick("minute")}`.replace(/\s/g, "");
  return `${pick("day")} ${pick("month")} ${clock}`.trim();
}

export function invoiceSentPhrase(value: string | Date | null | undefined): string {
  const when = invoiceSentLabel(value);
  return when ? `Sent ${when}` : "Sent";
}

/** A TEST job may send, and only to the test inbox. A real job needs the invoice switch and a PM email. */
export function invoiceRecipient(testJob: boolean): { to: string } | { blocked: string } {
  if (!testJob) return { blocked: "Real-job invoice email is off. Nothing was sent." };
  return { to: invoiceTestRecipient };
}

export function invoiceSendTarget(input: { testJob: boolean; live: boolean; pmEmail: string }): { to: string; cc: string } | { blocked: string } {
  if (input.testJob) return { to: invoiceTestRecipient, cc: "" };
  if (!input.live) return { blocked: "Real-job invoice email is off. Nothing was sent." };
  const email = input.pmEmail.replace(/[\r\n]+/g, " ").trim();
  if (!email.includes("@")) return { blocked: "This job has no property manager email. Nothing was sent." };
  return { to: email, cc: "" };
}
