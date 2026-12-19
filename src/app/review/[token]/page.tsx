import { Suspense } from "react";
import type { Metadata } from "next";
import { connection } from "next/server";
import { companyName } from "@/lib/platform/feedback/copy";
import { feedbackSecret, readFeedbackToken } from "@/lib/platform/feedback/token";
import { readSharedReview } from "@/lib/platform/pm-review/run";

export const metadata: Metadata = { title: "A review", robots: { index: false, follow: false } };

export default function Page({ params }: { params: Promise<{ token: string }> }) {
  return (
    <Suspense fallback={<main className="mx-auto max-w-md px-5 py-10 text-sm text-slate-600">Loading…</main>}>
      <ReviewPage params={params} />
    </Suspense>
  );
}

async function ReviewPage({ params }: { params: Promise<{ token: string }> }) {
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
  const review = await readSharedReview(parsed.jobId);
  if (!review) {
    return (
      <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-5 py-10">
        <h1 className="text-2xl font-semibold text-brand-navy">This review is not available.</h1>
      </main>
    );
  }
  const company = companyName(review.business);
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col px-5 py-10">
      <p className="text-sm font-semibold text-brand-navy">{company}</p>
      <h1 className="mt-3 text-2xl font-semibold text-brand-navy">{review.address || "The job"}</h1>
      <p className="mt-6 text-sm text-slate-600">Score</p>
      <p className="text-3xl font-semibold text-brand-navy">{review.score}/10</p>
      <p className="mt-6 whitespace-pre-wrap text-base">{review.comment.trim() || "No written comment."}</p>
    </main>
  );
}
