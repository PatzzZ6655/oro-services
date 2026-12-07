"use client";

import { useState } from "react";
import Link from "next/link";
import { companyName, feedbackAverages, followUpLetter, quietHours, quoteLine, replySubject, rowKind, scoreLabel, slackPreview, testFeedbackJob, threadSubject, type FeedbackCopy } from "@/lib/platform/feedback/copy";
import { feedbackMatches, type FeedbackFilter, type FeedbackRow } from "@/lib/platform/feedback/store";

const filters: { id: FeedbackFilter; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "good", label: "好评" },
  { id: "mid", label: "中评" },
  { id: "follow-up", label: "需要跟进" },
  { id: "resolved", label: "已解决" },
  { id: "unquoted", label: "未引用" },
  { id: "quoted", label: "已引用" },
];

function when(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Melbourne", day: "numeric", month: "short", year: "numeric" }).format(date);
}

export function FeedbackScreen({ rows, note, preview }: { rows: FeedbackRow[]; note: string; preview: FeedbackCopy & { link: string } }) {
  const [filter, setFilter] = useState<FeedbackFilter>("all");
  const [items, setItems] = useState(rows);
  const [status, setStatus] = useState("");
  const shown = items.filter((row) => feedbackMatches(row, filter));
  const averages = feedbackAverages(items);
  const mean = (value: number | null) => (value == null ? "" : value.toFixed(1));

  async function resolve(id: string) {
    const response = await fetch("/internal/platform/feedback/resolve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id }),
    });
    const body = (await response.json().catch(() => null)) as { resolved?: boolean; reason?: string } | null;
    if (body?.resolved) setItems((current) => current.map((row) => (row.id === id ? { ...row, followState: "resolved" } : row)));
    setStatus(body?.reason || "没有保存。");
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-6">
      <p className="text-sm">
        <Link href="/internal" className="font-semibold text-brand-navy underline">
          Staff portal
        </Link>
      </p>
      <h1 className="mt-2 text-2xl font-semibold text-brand-navy">评价 Feedback</h1>
      <p className="mt-2 text-sm text-slate-600">预览 Preview only. 没有邮件，没有短信，没有发给物业经理，Slack 也不会发出去。</p>
      <p className="mt-3 text-sm">{note}</p>
      <section className="mt-4 rounded-md border border-slate-200 p-3 text-sm">
        <h2 className="font-semibold text-brand-navy">测试工单 TEST job</h2>
        <p className="mt-1 text-slate-600">
          {testFeedbackJob.address} · {companyName(testFeedbackJob.business)} · {testFeedbackJob.phone}
        </p>
        <h3 className="mt-3 font-semibold">短信</h3>
        <p className="mt-1 whitespace-pre-wrap">{preview.sms}</p>
        <h3 className="mt-3 font-semibold">邮件 · {preview.subject}</h3>
        <p className="mt-1 whitespace-pre-wrap">{preview.email}</p>
        {preview.link.startsWith("http") || preview.link.startsWith("/") ? (
          <p className="mt-3">
            <a href={preview.link} className="font-semibold text-brand-navy underline">
              打开评价页
            </a>
          </p>
        ) : (
          <p className="mt-3">{preview.link}</p>
        )}
      </section>
      <p className="mt-4 text-sm text-slate-700">
        {averages.scoreCount > 0 ? `平均 0–10：${mean(averages.scoreMean)}（${averages.scoreCount}）` : "还没有 0–10 的评价。"}
        {averages.starCount > 0 ? ` 旧星级：${mean(averages.starMean)} / 5（${averages.starCount}）` : ""}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        {filters.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setFilter(item.id)}
            className={`h-10 rounded-full px-3 text-sm font-semibold ${filter === item.id ? "bg-brand-navy text-white" : "border border-slate-300"}`}
          >
            {item.label}
          </button>
        ))}
      </div>
      {shown.length === 0 ? <p className="mt-4 text-sm">没有评价。</p> : null}
      <ul className="mt-4 space-y-3">
        {shown.map((row) => (
          <li key={row.id} className="rounded-md border border-slate-200 p-3 text-sm">
            <p className="font-semibold text-brand-navy">
              {companyName(row.business)} · {scoreLabel(row)}
            </p>
            <p className="text-slate-600">
              {row.address || row.jobId} · {when(row.receivedAt)}
              {rowKind(row) === "mid" ? " · 中评" : ""}
              {row.quoteState === "unquoted" ? " · 未引用" : ""}
              {row.quoteState === "quoted" ? " · 已引用" : ""}
              {row.followState === "open" ? " · 需要跟进" : ""}
              {row.followState === "resolved" ? " · 已解决" : ""}
            </p>
            {row.comment ? <p className="mt-2 whitespace-pre-wrap">{row.comment}</p> : null}
            {rowKind(row) === "follow-up" ? <FollowUpPreview row={row} /> : null}
            {row.followState === "open" ? (
              <button type="button" onClick={() => void resolve(row.id)} className="mt-2 h-10 rounded-md border border-brand-navy px-3 font-semibold text-brand-navy">
                已解决
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {status ? <p className="mt-4 text-sm">{status}</p> : null}
    </div>
  );
}

function FollowUpPreview({ row }: { row: FeedbackRow }) {
  const timing = quietHours(new Date(row.receivedAt));
  const plan = row.followPlan || (timing.queued ? "queued" : "preview");
  const note = plan === "already" ? "这单已经排过一封，不会再发。" : plan === "queued" ? "排队到早上 8 点。预览，不会发送。" : "预览，不会发送。回复原邮件线程，公司署名，不是 Pat。";
  return (
    <div className="mt-3 rounded-md bg-fuchsia-50 p-3">
      <p className="font-semibold">跟进邮件</p>
      <p className="mt-1">{replySubject(threadSubject(row.address, row.business))}</p>
      <pre className="mt-2 whitespace-pre-wrap font-sans">{followUpLetter({ firstName: "there", business: row.business, address: row.address })}</pre>
      <p className="mt-2">{note}</p>
      <pre className="mt-2 whitespace-pre-wrap font-sans text-slate-700">{slackPreview(row)}</pre>
    </div>
  );
}

export function ReviewCopyButton({ row }: { row: FeedbackRow }) {
  const [label, setLabel] = useState(row.quoteState === "quoted" ? "已引用" : "复制好评");

  async function copy() {
    const line = quoteLine(row.stars, row.comment, row.score);
    try {
      await navigator.clipboard.writeText(line);
    } catch {
      setLabel("没有复制到剪贴板");
      return;
    }
    if (row.quoteState !== "unquoted") {
      setLabel("已引用");
      return;
    }
    const response = await fetch("/internal/platform/feedback/quote", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: row.id }),
    });
    const body = (await response.json().catch(() => null)) as { quoted?: boolean } | null;
    setLabel(body?.quoted ? "已引用" : "已复制，引用状态没保存");
  }

  return (
    <button type="button" onClick={() => void copy()} className="mt-2 h-10 rounded-md border border-brand-navy px-3 text-sm font-semibold text-brand-navy">
      {label}
    </button>
  );
}
