import { Suspense } from "react";
import type { Metadata } from "next";
import { Authed } from "@/app/jobs/authed";
import { CalendarScreen } from "@/components/jobs/calendar-screen";
import { Screen, Spinner } from "@/components/jobs/ui";

export const metadata: Metadata = { title: "Calendar" };

export default function Page() {
  return (
    <Suspense fallback={<Screen title="Calendar"><Spinner label="Opening" /></Screen>}>
      <Authed>
        <CalendarScreen />
      </Authed>
    </Suspense>
  );
}
