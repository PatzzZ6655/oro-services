import type { BookingCardRow, BookingCardStatus } from "@/lib/platform/bookings/card/types";

const transitions: Record<BookingCardStatus, readonly BookingCardStatus[]> = {
  confirmed: ["reschedule_requested", "rescheduled", "completed", "cancelled"],
  reschedule_requested: ["confirmed", "rescheduled", "completed", "cancelled"],
  rescheduled: ["reschedule_requested", "rescheduled", "completed", "cancelled"],
  completed: [],
  cancelled: [],
};

export function isBookingCardStatus(value: string): value is BookingCardStatus {
  return (
    value === "confirmed" ||
    value === "reschedule_requested" ||
    value === "rescheduled" ||
    value === "completed" ||
    value === "cancelled"
  );
}

export function canTransitionBookingCard(from: BookingCardStatus, to: BookingCardStatus): boolean {
  return transitions[from].includes(to);
}

export function bookingCardUnavailableMessage(): string {
  return "This booking card is not available.";
}

/** On-card wording keeps the 24-hour policy without telling the tenant to reply to an email. */
export function bookingCardChangeNotice(): string {
  return "If you need to change this time, please let us know at least 24 hours beforehand. You can request a change on this card, and we'll arrange another time.";
}

/** Invalid, revoked, and cancelled cards fail closed. Completed cards stay readable. */
export function bookingCardPubliclyAvailable(row: BookingCardRow): boolean {
  if (row.revokedAt) return false;
  if (row.status === "cancelled") return false;
  return true;
}

export function bookingCardOpenForReschedule(row: BookingCardRow): boolean {
  if (!bookingCardPubliclyAvailable(row)) return false;
  return row.status === "confirmed" || row.status === "rescheduled";
}

export function bookingCardStatusLabel(status: BookingCardStatus): string {
  if (status === "reschedule_requested") return "Reschedule requested";
  if (status === "rescheduled") return "Rescheduled";
  if (status === "completed") return "Completed";
  if (status === "cancelled") return "Cancelled";
  return "Confirmed";
}
