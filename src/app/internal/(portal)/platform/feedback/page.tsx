import { Suspense } from "react";
import type { Metadata } from "next";
import { FeedbackScreen } from "@/components/platform/feedback";
import { requireUser } from "@/lib/auth/current";
import { loadFeedback, testJobPreview } from "@/lib/platform/feedback/live";

export const metadata: Metadata = { title: "Feedback" };

export default function Page() {
  return (
    <Suspense fallback={<p className="px-4 py-16 text-sm text-slate-600">Loading feedback…</p>}>
      <Screen />
    </Suspense>
  );
}

async function Screen() {
  await requireUser();
  const loaded = await loadFeedback();
  return <FeedbackScreen rows={loaded.rows} note={loaded.note} preview={testJobPreview()} />;
}
