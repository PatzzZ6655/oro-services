import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  applicationName: "ORO Orders",
  robots: { index: false, follow: false, nocache: true },
  manifest: "/jobs/list/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "ORO Orders",
    statusBarStyle: "default",
  },
  icons: {
    icon: [
      { url: "/jobs/icons/icon-orders.svg", type: "image/svg+xml" },
      { url: "/jobs/icons/icon-192-orders.png", sizes: "192x192", type: "image/png" },
      { url: "/jobs/icons/icon-512-orders.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/jobs/icons/apple-touch-icon-orders.png", sizes: "180x180", type: "image/png" }],
    shortcut: [{ url: "/jobs/icons/icon-192-orders.png", sizes: "192x192", type: "image/png" }],
  },
};

export const viewport: Viewport = {
  themeColor: "#ffffff",
  colorScheme: "light",
};

export default function JobsListLayout({ children }: { children: ReactNode }) {
  return children;
}
