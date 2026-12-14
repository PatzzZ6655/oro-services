import { formatTenantSms } from "@/lib/jobs-app/sms-layout";
import { thankYouVoucherSentence } from "@/lib/jobs-app/sms";
import type { Business } from "@/lib/jobs-app/types";

export function leaveBrand(business: Business): string {
  return business === "emporo" ? "Emporo Plumbing" : "Emoro Building";
}

export function leaveFirstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? "";
}

/** Make drops the state and everything after it when the address contains " VIC ". */
export function leaveShortAddress(address: string): string {
  const at = address.indexOf(" VIC ");
  return at >= 0 ? address.slice(0, at) : address;
}

/** Same six characters Make uses: the job id without dashes, positions 26–31. */
export function leaveVoucherCode(business: Business, jobId: string): string {
  const tail = jobId.replace(/-/g, "").toUpperCase().slice(26, 32);
  if (tail.length < 6) return "";
  return `${business === "emporo" ? "EMP" : "EMB"}-${tail}`;
}

/** Three months after the Melbourne date, as Make prints it: 7 Mar 2027. */
export function leaveVoucherExpiryText(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const pick = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? "0");
  const shifted = new Date(Date.UTC(pick("year"), pick("month") - 1 + 3, pick("day")));
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][shifted.getUTCMonth()] ?? "";
  return `${shifted.getUTCDate()} ${month} ${shifted.getUTCFullYear()}`;
}

/**
 * Complete sentence. Review and voucher are added only when those strings are passed.
 * Order is thank-you, review clause, voucher sentence, sign-off.
 */
function leaveHello(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "Hi";
  if (/^all$/i.test(trimmed) || /\sand\s/i.test(trimmed)) return `Hi ${trimmed}`;
  const first = leaveFirstName(trimmed);
  return first ? `Hi ${first}` : "Hi";
}

export function leaveSms(input: { name: string; brand: string; address: string; outcome: "complete" | "return"; reviewLink?: string; voucher?: string }): string {
  const hello = leaveHello(input.name);
  if (input.outcome === "return") {
    return formatTenantSms(`${hello}, ${input.brand} here. Today's work at ${input.address} is done. We will be in touch soon to arrange the next visit. Thank you for your patience. - ${input.brand}`);
  }
  const link = (input.reviewLink ?? "").trim();
  const review = link ? ` If you were happy with our work, we'd really appreciate a review: ${link}` : "";
  const voucher = (input.voucher ?? "").trim();
  const thanks = voucher ? ` ${voucher}` : "";
  return formatTenantSms(`${hello}, the works at ${leaveShortAddress(input.address)} are now complete. Thank you for your cooperation and understanding, and all the best!${review}${thanks} - ${input.brand}`);
}

/** The Job complete text shown before Leave is submitted. A skipped departure uses this, never the Depart sentence. */
export function leaveFinishSms(input: {
  name: string;
  business: Business;
  address: string;
  jobId: string;
  includeVoucher: boolean;
  reviewLink?: string;
  now?: Date;
}): string {
  const code = input.includeVoucher ? leaveVoucherCode(input.business, input.jobId) : "";
  const voucher = code ? thankYouVoucherSentence(code, leaveVoucherExpiryText(input.now)) : "";
  return leaveSms({
    name: input.name,
    brand: leaveBrand(input.business),
    address: input.address,
    outcome: "complete",
    reviewLink: input.reviewLink ?? "",
    voucher,
  });
}
