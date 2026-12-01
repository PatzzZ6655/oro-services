"use client";

import { useState, type FormEvent } from "react";
import { smsComposeHref } from "@/lib/sms-link";

export function ChaseBookForm({ token }: { token: string }) {
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setPending(true);
    try {
      const response = await fetch("/api/platform/chase/book", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, date: data.get("date"), time: data.get("time") }),
      });
      const payload = (await response.json().catch(() => null)) as { message?: string } | null;
      setNote(payload?.message || "没有保存。");
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit} className="mt-4 flex flex-col gap-3">
      <label className="text-sm text-slate-700">
        日期
        <input name="date" type="date" required className="mt-1 min-h-12 w-full rounded-2xl border border-slate-300 bg-white px-3 text-base" />
      </label>
      <label className="text-sm text-slate-700">
        时间
        <input name="time" type="time" required className="mt-1 min-h-12 w-full rounded-2xl border border-slate-300 bg-white px-3 text-base" />
      </label>
      <button type="submit" disabled={pending} className="min-h-14 rounded-2xl bg-brand-navy px-4 text-lg font-semibold text-white">
        记下这个时间
      </button>
      {note ? <p className="text-base text-slate-800">{note}</p> : null}
    </form>
  );
}

export function ChaseNextForm({ token, phone, text }: { token: string; phone: string; text: string }) {
  const [note, setNote] = useState("");
  const href = smsComposeHref(phone, text);

  async function record() {
    const response = await fetch("/api/platform/chase/next", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    const payload = (await response.json().catch(() => null)) as { message?: string } | null;
    setNote(payload?.message || "没有保存。");
  }

  return (
    <div className="mt-4 flex flex-col gap-3">
      <p className="whitespace-pre-wrap rounded-2xl bg-slate-100 px-4 py-3 text-base text-slate-900">{text}</p>
      <a href={href} onClick={() => void record()} className="flex min-h-14 items-center justify-center rounded-2xl bg-brand-navy px-4 text-lg font-semibold text-white">
        打开短信
      </a>
      <p className="text-sm text-slate-600">从这页不会发出短信。打开短信后由你自己发送。</p>
      {note ? <p className="text-base text-slate-800">{note}</p> : null}
    </div>
  );
}

export function ChaseDraftForm({ token }: { token: string }) {
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);

  async function confirm() {
    setPending(true);
    try {
      const response = await fetch("/api/platform/chase/next", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const payload = (await response.json().catch(() => null)) as { message?: string } | null;
      setNote(payload?.message || "没有保存。");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="mt-4">
      <button type="button" disabled={pending} onClick={() => void confirm()} className="min-h-14 w-full rounded-2xl bg-brand-navy px-4 text-lg font-semibold text-white">
        记下这封草稿
      </button>
      <p className="mt-2 text-sm text-slate-600">这是同一封介绍邮件的回复草稿。不会自动发送。</p>
      {note ? <p className="mt-3 text-base text-slate-800">{note}</p> : null}
    </div>
  );
}

export function ChaseWhenForm({ token }: { token: string }) {
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setPending(true);
    try {
      const response = await fetch("/api/platform/chase/when", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, date: data.get("date"), time: data.get("time") }),
      });
      const payload = (await response.json().catch(() => null)) as { message?: string; draft?: { body?: string } } | null;
      setNote([payload?.message, payload?.draft?.body].filter(Boolean).join("\n\n") || "没有保存。");
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={submit} className="mt-4 flex flex-col gap-3">
      <label className="text-sm text-slate-700">
        日期
        <input name="date" type="date" required className="mt-1 min-h-12 w-full rounded-2xl border border-slate-300 bg-white px-3 text-base" />
      </label>
      <label className="text-sm text-slate-700">
        时间（可不填）
        <input name="time" type="time" className="mt-1 min-h-12 w-full rounded-2xl border border-slate-300 bg-white px-3 text-base" />
      </label>
      <button type="submit" disabled={pending} className="min-h-14 rounded-2xl bg-brand-navy px-4 text-lg font-semibold text-white">
        改时间
      </button>
      {note ? <p className="whitespace-pre-wrap text-base text-slate-800">{note}</p> : null}
    </form>
  );
}

export function ChaseWaitForm({ token }: { token: string }) {
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);

  async function save(date: string, time: string) {
    setPending(true);
    try {
      const response = await fetch("/api/platform/chase/wait", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, date, time }),
      });
      const payload = (await response.json().catch(() => null)) as { message?: string } | null;
      setNote(payload?.message || "没有保存。");
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      className="mt-4 flex flex-col gap-3"
      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        void save(String(data.get("date") ?? ""), String(data.get("time") ?? ""));
      }}
    >
      <label className="text-sm text-slate-700">
        日期（可不填）
        <input name="date" type="date" className="mt-1 min-h-12 w-full rounded-2xl border border-slate-300 bg-white px-3 text-base" />
      </label>
      <label className="text-sm text-slate-700">
        时间（可不填）
        <input name="time" type="time" className="mt-1 min-h-12 w-full rounded-2xl border border-slate-300 bg-white px-3 text-base" />
      </label>
      <button type="submit" disabled={pending} className="min-h-14 rounded-2xl bg-brand-navy px-4 text-lg font-semibold text-white">
        记下跟进日期
      </button>
      <button type="button" disabled={pending} onClick={() => void save("", "")} className="min-h-14 rounded-2xl border border-slate-300 bg-white px-4 text-lg font-semibold text-slate-900">
        不选日期
      </button>
      {note ? <p className="text-base text-slate-800">{note}</p> : null}
    </form>
  );
}
