import { parseBookingInstant } from "@/lib/platform/bookings/card/time";
import { BOOKING_RESCHEDULE_MAX_SLOTS, type BookingSlotWindow } from "@/lib/platform/bookings/card/types";

export function parseBookingSlotWindow(value: unknown): BookingSlotWindow | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const start = typeof row.start === "string" ? parseBookingInstant(row.start) : null;
  if (!start) return null;
  const endRaw = typeof row.end === "string" ? row.end : "";
  const end = endRaw ? parseBookingInstant(endRaw) : start;
  if (!end) return null;
  if (Date.parse(end) < Date.parse(start)) return null;
  return { start, end };
}

/** Tenants may offer one to three preferred windows. Extra or invalid windows are refused. */
export function parseRequestedSlots(value: unknown): BookingSlotWindow[] | null {
  if (!Array.isArray(value)) return null;
  if (value.length < 1 || value.length > BOOKING_RESCHEDULE_MAX_SLOTS) return null;
  const slots: BookingSlotWindow[] = [];
  for (const item of value) {
    const slot = parseBookingSlotWindow(item);
    if (!slot) return null;
    slots.push(slot);
  }
  return slots;
}

export function parseStoredSlots(value: unknown): BookingSlotWindow[] {
  if (typeof value === "string") {
    try {
      return parseStoredSlots(JSON.parse(value));
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  return value.map(parseBookingSlotWindow).filter((slot): slot is BookingSlotWindow => Boolean(slot));
}
