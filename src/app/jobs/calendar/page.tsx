import { Suspense } from "react";
import type { Metadata } from "next";
import { Authed } from "@/app/jobs/authed";
import { CalendarScreen } from "@/components/jobs/calendar-screen";
import { Screen, Spinner } from "@/components/jobs/ui";

export const metadata: Metadata = {
  title: "Calendar",
  applicationName: "ORO Calendar",
  robots: { index: false, follow: false },
  manifest: "/jobs/calendar/manifest.webmanifest",
  appleWebApp: { capable: true, title: "ORO Calendar", statusBarStyle: "default" },
  icons: {
    icon: [
      { url: "/jobs/calendar/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/jobs/calendar/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/jobs/calendar/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
};

export default function Page() {
  return (
    <Suspense fallback={<Screen title="Calendar"><Spinner label="Opening" /></Screen>}>
      <Authed>
        <CalendarScreen />
      </Authed>
    </Suspense>
  );
}
