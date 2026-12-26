import { neon } from "@neondatabase/serverless";
import { databaseConnectionString } from "@/lib/jobs/connection";
import type { Query } from "@/lib/jobs/queries";
import { assertShadowBranch, platformDatabaseDecision } from "@/lib/platform/automations/types";
import { memoryBookingCardStore } from "@/lib/platform/bookings/card/memory-store";
import { createSqlBookingCardStore } from "@/lib/platform/bookings/card/sql-store";
import type { BookingCardStore } from "@/lib/platform/bookings/card/store";

let overrideStore: BookingCardStore | null = null;
let sqlStore: BookingCardStore | null = null;

export function setBookingCardStoreForTests(store: BookingCardStore | null): void {
  overrideStore = store;
}

async function openShadowQuery(): Promise<Query | null> {
  const url = process.env.PLATFORM_DATABASE_URL?.trim() ?? "";
  const decision = platformDatabaseDecision(url);
  if (decision !== "check") return null;
  try {
    const sql = neon(databaseConnectionString(url));
    const query: Query = async (text, params = []) => (await sql.query(text, params)) as never[];
    const found = await query<{ branch: string | null }>(`SELECT current_setting('neon.branch_id', true) AS branch`);
    const branch = found[0]?.branch ?? "";
    assertShadowBranch(branch);
    return query;
  } catch {
    return null;
  }
}

/**
 * Prefer the platform test branch when the additive tables exist.
 * Production is never opened. If the migration has not been applied, stay on the
 * process memory store so this pull request remains non-destructive.
 */
export async function bookingCardStore(): Promise<BookingCardStore> {
  if (overrideStore) return overrideStore;
  if (sqlStore) return sqlStore;
  const query = await openShadowQuery();
  if (!query) return memoryBookingCardStore();
  try {
    await query("SELECT 1 FROM platform.booking_cards LIMIT 1");
    sqlStore = createSqlBookingCardStore(query);
    return sqlStore;
  } catch {
    return memoryBookingCardStore();
  }
}
