import { Suspense } from "react";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { RateForm } from "@/components/rate/form";
import { JOBS_COOKIE, readJobsSession } from "@/lib/jobs-app/session";
import { companyName } from "@/lib/platform/feedback/copy";
import { loadPublicFeedback } from "@/lib/platform/feedback/live";
import { feedbackSecret, readFeedbackToken } from "@/lib/platform/feedback/token";

export const metadata: Metadata = { title: "How did we go?", robots: { index: false, follow: false } };

export default function Page({ params }: { params: Promise<{ token: string }> }) {
  return (
    <Suspense fallback={<main className="mx-auto max-w-md px-5 py-10 text-sm text-slate-600">Loading…</main>}>
      <RatePage params={params} />
    </Suspense>
  );
}

async function RatePage({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const { token } = await params;
  const parsed = readFeedbackToken(decodeURIComponent(token), feedbackSecret());
  if (!parsed) {
    return (
      <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-5 py-10">
        <h1 className="text-2xl font-semibold text-brand-navy">This link is not valid.</h1>
      </main>
    );
  }
  const existing = await loadPublicFeedback(parsed.jobId);
  const staff = Boolean(await readJobsSession((await cookies()).get(JOBS_COOKIE)?.value));
  return (
    <RateForm
      token={token}
      company={companyName(parsed.business)}
      tone={parsed.business === "emoro" ? "orange" : "blue"}
      staff={staff}
      submitted={existing ? { score: existing.score ?? existing.stars, comment: existing.comment } : null}
    />
  );
}
