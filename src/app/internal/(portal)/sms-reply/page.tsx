import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { requireUser } from "@/lib/auth/current";
import { SmsReplyForm } from "@/components/internal/sms-reply-form";
import type { SmsReplyBrand } from "@/lib/sms-reply-client";
import { PortalFallback, PortalFrame } from "@/components/internal/portal-frame";

export const metadata: Metadata = {
  title: "SMS reply",
  applicationName: "SMS",
  robots: { index: false, follow: false },
  manifest: "/internal/sms/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    title: "SMS",
    statusBarStyle: "default",
  },
  icons: {
    icon: [
      { url: "/internal/sms/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/internal/sms/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/internal/sms/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
};

export default function Page({ searchParams }: { searchParams: Promise<{ job?: string; business?: string; depart?: string; stage?: string }> }) {
  return (
    <Suspense fallback={<PortalFallback />}>
      <SmsReplyPage searchParams={searchParams} />
    </Suspense>
  );
}

async function SmsReplyPage({ searchParams }: { searchParams: Promise<{ job?: string; business?: string; depart?: string; stage?: string }> }) {
  await connection();
  const user = await requireUser();
  const query = await searchParams;
  const job = (query.job ?? "").trim().slice(0, 80);
  const business: "" | SmsReplyBrand = query.business === "emoro" || query.business === "emporo" ? query.business : "";
  return (
    <PortalFrame email={user.email} name={user.name} showLogo={false}>
      <h1 className="text-2xl font-semibold text-brand-navy">SMS reply</h1>
      <p className="mt-2 text-sm leading-relaxed text-slate-600">
        Paste the customer&apos;s text or a screenshot, dictate what you want to say in Chinese, then send the English yourself.
      </p>
      <div className="mt-4">
        <SmsReplyForm initialJobId={job} initialBusiness={business} initialLeaveStage={query.stage === "leave"} departReady={query.stage !== "leave" && (query.depart === "1" || Boolean(job))} />
      </div>
    </PortalFrame>
  );
}
