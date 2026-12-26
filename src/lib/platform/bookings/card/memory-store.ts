import type { BookingCardStore } from "@/lib/platform/bookings/card/store";
import type { BookingCardRow, BookingRescheduleRequest } from "@/lib/platform/bookings/card/types";

function clone<T>(value: T): T {
  return structuredClone(value);
}

export function createMemoryBookingCardStore(): BookingCardStore {
  const cards = new Map<string, BookingCardRow>();
  const byHash = new Map<string, string>();
  const requests = new Map<string, BookingRescheduleRequest>();

  return {
    async insertCard(row) {
      cards.set(row.id, clone(row));
      byHash.set(row.tokenHash, row.id);
    },
    async updateCard(row) {
      cards.set(row.id, clone(row));
      byHash.set(row.tokenHash, row.id);
    },
    async findCardById(id) {
      const row = cards.get(id);
      return row ? clone(row) : null;
    },
    async findCardByTokenHash(tokenHash) {
      const id = byHash.get(tokenHash);
      if (!id) return null;
      const row = cards.get(id);
      return row ? clone(row) : null;
    },
    async insertRequest(row) {
      requests.set(row.id, clone(row));
    },
    async updateRequest(row) {
      requests.set(row.id, clone(row));
    },
    async findRequestById(id) {
      const row = requests.get(id);
      return row ? clone(row) : null;
    },
    async listRequests(bookingCardId) {
      return [...requests.values()]
        .filter((row) => row.bookingCardId === bookingCardId)
        .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
        .map(clone);
    },
    async pendingRequest(bookingCardId) {
      const pending = [...requests.values()]
        .filter((row) => row.bookingCardId === bookingCardId && row.status === "pending")
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      return pending[0] ? clone(pending[0]) : null;
    },
  };
}

const globalStore = globalThis as typeof globalThis & { __oroBookingCardStore?: BookingCardStore };

export function memoryBookingCardStore(): BookingCardStore {
  globalStore.__oroBookingCardStore ??= createMemoryBookingCardStore();
  return globalStore.__oroBookingCardStore;
}

export function resetMemoryBookingCardStore(): void {
  globalStore.__oroBookingCardStore = createMemoryBookingCardStore();
}
