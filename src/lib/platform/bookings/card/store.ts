import type { BookingCardRow, BookingRescheduleRequest } from "@/lib/platform/bookings/card/types";

export type BookingCardStore = {
  /** SQL runtime binds a single connection and row locks for the whole service operation. */
  transaction?<T>(fn: (store: BookingCardStore) => Promise<T>): Promise<T>;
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
