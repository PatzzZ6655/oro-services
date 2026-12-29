import { A11_ORG_ID, openA11PersistentQuery } from "@/lib/platform/persistent-links/runtime";
import { createSqlBookingCardStore } from "@/lib/platform/bookings/card/sql-store";
import type { BookingCardStore } from "@/lib/platform/bookings/card/store";

let overrideStore: BookingCardStore|null=null;
/** Explicit dependency injection for isolated tests only; no runtime memory fallback. */
export function setBookingCardStoreForTests(store:BookingCardStore|null):void {overrideStore=store;}
export async function bookingCardStore():Promise<BookingCardStore>{
  if(overrideStore)return overrideStore;
  const query=await openA11PersistentQuery();
  return createSqlBookingCardStore(query,{orgId:A11_ORG_ID,requireTransaction:true});
}
