import { Suspense } from "react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { BookingCardPage, BookingCardUnavailable } from "@/components/booking/booking-card";
import { bookingCardUnavailableMessage } from "@/lib/platform/bookings/card/lifecycle";
import { bookingCardStore } from "@/lib/platform/bookings/card/runtime";
import { readPublicBookingCard } from "@/lib/platform/bookings/card/service";

export const metadata: Metadata = {
  title: "Booking",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function Page({ params }: { params: Promise<{ token: string }> }) {
  return (
    <Suspense fallback={<main className="mx-auto max-w-lg px-5 py-10 text-sm text-slate-600">Loading booking…</main>}>
      <BookingTokenPage params={params} />
    </Suspense>
  );
}

async function BookingTokenPage({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const { token } = await params;
  let given = token;
  try {
    given = decodeURIComponent(token);
  } catch {
    return <BookingCardUnavailable message={bookingCardUnavailableMessage()} />;
  }
  const view = await bookingCardStore().then(store=>readPublicBookingCard(given,{store})).catch(()=>({available:false as const,state:"unavailable" as const,message:bookingCardUnavailableMessage()}));
  if (!view.available) return <BookingCardUnavailable message={view.message} />;
  return <BookingCardPage token={given} initial={view} />;
}
