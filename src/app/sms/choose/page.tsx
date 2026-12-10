import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { StatusSmsChooser } from "@/components/sms/status-sms-chooser";
import { mergeSmsChooser, smsChooserFromParams, smsPickToChooser } from "@/lib/sms-chooser";
import { findSmsPick } from "@/lib/sms-job-pick";
import { loadSmsPicks } from "@/lib/sms-job-pick-live";
import { loadIntroDetails } from "@/lib/platform/jobs/intro-details";

export const metadata: Metadata = {
  title: "SMS",
  robots: { index: false, follow: false },
};

export default function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return (
    <Suspense fallback={<p className="px-4 py-8 text-sm text-slate-600">Loading the message</p>}>
      <Chooser searchParams={searchParams} />
    </Suspense>
  );
}

function first(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? "" : value ?? "";
}

async function Chooser({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await connection();
  const raw = await searchParams;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(raw)) params.set(key, first(value));
  const jobId = params.get("job")?.trim() ?? "";
  let fields = smsChooserFromParams(params);
  let note = "";
  if (jobId) {
    const loaded = await loadSmsPicks();
    const job = loaded.ok ? findSmsPick(loaded.jobs, jobId) : null;
    if (!loaded.ok) note = loaded.message;
    else if (!job) note = "That job was not found.";
    else fields = mergeSmsChooser(fields, { ...smsPickToChooser(job), jobId: job.id }, await loadIntroDetails(job.id));
  }
  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col gap-4 bg-slate-50 px-4 py-6 text-slate-800">
      <h1 className="text-2xl font-semibold text-brand-navy">SMS</h1>
      {fields.address ? <p className="text-base">{fields.address}</p> : null}
      {fields.status ? <p className="text-sm text-slate-600">{fields.status}{fields.brand ? ` · ${fields.brand}` : ""}</p> : null}
      {note ? <p className="text-base text-slate-700">{note}</p> : null}
      {fields.address || fields.tenantPhone || (fields.tenants ?? []).length > 0 || !note ? <StatusSmsChooser job={fields} /> : null}
    </main>
  );
}
