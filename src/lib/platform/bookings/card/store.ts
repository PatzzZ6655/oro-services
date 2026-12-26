import type { BookingCardRow, BookingRescheduleRequest } from "@/lib/platform/bookings/card/types";

export type BookingCardStore = {
  insertCard(row: BookingCardRow): Promise<void>;
  updateCard(row: BookingCardRow): Promise<void>;
  findCardById(id: string): Promise<BookingCardRow | null>;
  findCardByTokenHash(tokenHash: string): Promise<BookingCardRow | null>;
  insertRequest(row: BookingRescheduleRequest): Promise<void>;
  updateRequest(row: BookingRescheduleRequest): Promise<void>;
  findRequestById(id: string): Promise<BookingRescheduleRequest | null>;
  listRequests(bookingCardId: string): Promise<BookingRescheduleRequest[]>;
  pendingRequest(bookingCardId: string): Promise<BookingRescheduleRequest | null>;
};
