import { businessLabel, type Business } from "@/lib/jobs-app/types";
import { bookingAgencyCompanyName, bookingGreeting, bookingTenantFirstName } from "@/lib/platform/bookings/card/names";
import { formatBookingWhen } from "@/lib/platform/bookings/card/time";
import { formatBookingWorkText } from "@/lib/platform/bookings/card/work";
import type { BookingCardRow, BookingMailPlan } from "@/lib/platform/bookings/card/types";
import { bookingDayNotice } from "@/lib/platform/schedule/notice";
import { siteUrl } from "@/lib/content";

export type BookingNotifyInput = {
  card: Pick<
    BookingCardRow,
    | "business"
    | "tenantFirstName"
    | "tenantEmail"
    | "pmEmail"
    | "agencyCompanyName"
    | "propertyAddress"
    | "propertySuburb"
    | "scheduledStart"
    | "scheduledEnd"
    | "timezone"
    | "workItems"
    | "firstNotificationSentAt"
    | "firstNotificationPlannedAt"
  >;
  token?: string;
  kind?: "first_booking" | "follow_up";
  now?: Date;
};

function placeLabel(card: BookingNotifyInput["card"]): string {
  return card.propertyAddress.trim() || card.propertySuburb.trim() || "the property";
}

function bookingSubject(kind: "first_booking" | "follow_up", business: Business, place: string): string {
  const brand = businessLabel(business);
  if (kind === "follow_up") return `Updated visit to ${place} – ${brand}`;
  return `Repair Request At ${place} – ${brand}`;
}

function workBlock(card: BookingNotifyInput["card"]): string {
  const work = formatBookingWorkText(card.workItems);
  const agency = bookingAgencyCompanyName(card.agencyCompanyName);
  if (!work && !agency) return "";
  const heading = agency ? `Work for ${agency}:` : "Work:";
  return work ? `${heading}\n${work}` : heading;
}

/**
 * First booking: To tenant, CC PM, 24-hour notice, booking card link.
 * Follow-up: To tenant only, no PM CC, still keeps the 24-hour notice.
 */
export function planBookingNotification(input: BookingNotifyInput): Omit<BookingMailPlan, "scheduledSendAt" | "delayMs"> {
  const kind = input.kind ?? ((input.card.firstNotificationSentAt || input.card.firstNotificationPlannedAt) ? "follow_up" : "first_booking");
  const greeting = bookingGreeting(input.card.tenantFirstName);
  const place = placeLabel(input.card);
  const when = formatBookingWhen(input.card.scheduledStart, input.card.scheduledEnd, input.card.timezone);
  const brand = businessLabel(input.card.business);
  const work = workBlock(input.card);
  const token = (input.token ?? "").trim();
  const cardLink = token ? `${siteUrl}/b/${token}` : "";
  const visit = kind === "follow_up"
    ? `Just a quick update: we have changed our visit to ${place} to ${when}.`
    : `We have scheduled our visit to ${place} for ${when}.`;
  const lines = [
    `${greeting},`,
    "",
    visit,
    "",
    "Please make sure we can reach the work area.",
  ];
  if (work) {
    lines.push("", work);
  }
  lines.push("", bookingDayNotice);
  if (kind === "first_booking" && cardLink) {
    lines.push("", "You can view this booking and request a change here:", cardLink);
  } else if (kind === "follow_up") {
    lines.push("", "You can also use the booking card link from your original booking email.");
  }
  lines.push("", "Kind regards,", brand);
  const pm = input.card.pmEmail.trim().toLowerCase();
  return {
    kind,
    dryRun: true,
    liveSend: false,
    channel: "booking",
    to: input.card.tenantEmail.trim().toLowerCase(),
    cc: kind === "first_booking" && pm ? pm : "",
    subject: bookingSubject(kind, input.card.business, place),
    text: lines.join("\n"),
  };
}

export function bookingNotificationKeepsPolicy(text: string): boolean {
  return text.includes("at least 24 hours beforehand");
}

export function bookingNotificationUsesFirstName(text: string, storedName: string): boolean {
  const first = bookingTenantFirstName(storedName);
  if (!first) return text.startsWith("Hi,");
  if (!text.startsWith(`Hi ${first},`)) return false;
  const surname = storedName.trim().split(/\s+/).slice(1).join(" ");
  return !surname || !text.includes(surname);
}
