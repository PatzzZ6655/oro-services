import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { ChaseDraftForm, ChaseNextForm } from "@/components/platform/chase-pages";
import { nextStepView, readChasePageToken } from "@/lib/job-status/chase";
import { loadChase, openChaseQuery } from "@/lib/job-status/chase-store";

export const metadata: Metadata = { title: "还没回", robots: { index: false, follow: false } };

export default function Page({ params }: { params: Promise<{ token: string }> }) {
  return (
    <Suspense fallback={<p className="px-4 py-8 text-sm text-slate-600">Loading</p>}>
      <Next params={params} />
    </Suspense>
  );
}

async function Next({ params }: { params: Promise<{ token: string }> }) {
  await connection();
  const { token } = await params;
  const page = readChasePageToken(decodeURIComponent(token), process.env.TELEGRAM_WEBHOOK_SECRET ?? "");
  if (!page || page.kind !== "next") return <main className="mx-auto max-w-lg px-4 py-8 text-base text-slate-800">这个链接无效或已过期。</main>;
  const opened = await openChaseQuery().catch(() => ({ note: "The test database is not connected." }));
  if ("note" in opened) return <main className="mx-auto max-w-lg px-4 py-8 text-base text-slate-800">{opened.note}</main>;
  const chase = await loadChase(opened.query, page.chaseId);
  if (!chase || chase.jobId !== page.jobId) return <main className="mx-auto max-w-lg px-4 py-8 text-base text-slate-800">找不到这条跟进。</main>;
  const view = nextStepView(chase);
  return (
    <main className="mx-auto flex max-w-lg flex-col px-4 py-8">
      <h1 className="text-2xl font-semibold text-brand-navy">{view.kind === "sms" ? "第二次短信" : "第三次，邮件草稿"}</h1>
      <p className="mt-2 text-base text-slate-800">{chase.address || "（没有地址）"}</p>
      <p className="mt-1 text-sm text-slate-600">{chase.tenantName || "（没有名字）"} · {chase.phone || "（没有电话）"}</p>
      {view.kind === "sms" ? <ChaseNextForm token={token} phone={chase.phone} text={view.text} /> : <EmailDraft token={token} to={view.draft.to} subject={view.draft.subject} cc={view.draft.cc} inReplyTo={view.draft.inReplyTo} body={view.draft.body} emergency={chase.emergency === true} />}
    </main>
  );
}

function EmailDraft({ token, to, subject, cc, inReplyTo, body, emergency }: { token: string; to: string; subject: string; cc: string; inReplyTo: string; body: string; emergency: boolean }) {
  return (
    <section className="mt-4 rounded-2xl border border-slate-200 bg-white p-4">
      {emergency ? <p className="mb-3 text-base font-semibold text-rose-800">Draft only. This email is not sent from here.</p> : null}
      <p className="text-sm text-slate-600">主题</p>
      <p className="text-base text-slate-900">{subject}</p>
      {to ? (
        <>
          <p className="mt-3 text-sm text-slate-600">发给物业经理</p>
          <p className="text-base text-slate-900">{to}</p>
        </>
      ) : null}
      <p className="mt-3 text-sm text-slate-600">抄送物业经理</p>
      <p className="text-base text-slate-900">{cc || "（工单上没有物业经理邮箱）"}</p>
      <p className="mt-3 text-sm text-slate-600">回复同一线程</p>
      <p className="break-all text-base text-slate-900">{inReplyTo || "（还没有介绍邮件的线程）"}</p>
      <p className="mt-3 whitespace-pre-wrap text-base text-slate-900">{body}</p>
      <ChaseDraftForm token={token} />
    </section>
  );
}
