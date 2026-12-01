"use client";

import { useState, type FormEvent } from "react";

export function RateForm({ token, company, tone }: { token: string; company: string; tone: "orange" | "blue" }) {
  const [stars, setStars] = useState(0);
  const [comment, setComment] = useState("");
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const accent = tone === "orange" ? "bg-brand-orange" : "bg-brand-blue";
  const ink = tone === "orange" ? "text-brand-orange" : "text-brand-blue";

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (stars < 1) {
      setError("Tap a star first.");
      return;
    }
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/rate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, stars, comment }),
      });
      const body = (await response.json().catch(() => null)) as { message?: string } | null;
      if (!response.ok) {
        setError(body?.message || "That did not save. Please try again.");
        return;
      }
      setDone(true);
    } catch {
      setError("That did not save. Please try again.");
    } finally {
      setPending(false);
    }
  }

  if (done) {
    return (
      <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-5 py-10">
        <p className={`text-sm font-semibold ${ink}`}>{company}</p>
        <h1 className="mt-3 text-2xl font-semibold text-brand-navy">Thanks. We've got it.</h1>
      </main>
    );
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col px-5 py-8">
      <p className={`text-sm font-semibold ${ink}`}>{company}</p>
      <h1 className="mt-3 text-2xl font-semibold text-brand-navy">How did we go?</h1>
      <form onSubmit={(event) => void submit(event)} className="mt-8">
        <div className="flex justify-between gap-2" role="group" aria-label="Stars">
          {[1, 2, 3, 4, 5].map((value) => (
            <button
              key={value}
              type="button"
              aria-label={value === 1 ? "1 star" : `${value} stars`}
              aria-pressed={stars === value}
              onClick={() => setStars(value)}
              className={`flex h-14 flex-1 items-center justify-center rounded-2xl text-2xl ${stars >= value ? `${accent} text-white` : "border border-slate-300 bg-white text-slate-400"}`}
            >
              ★
            </button>
          ))}
        </div>
        <label className="mt-6 block text-sm text-slate-600" htmlFor="feedback-comment">
          Anything else you'd like to tell us? (optional)
        </label>
        <textarea
          id="feedback-comment"
          value={comment}
          onChange={(event) => setComment(event.target.value)}
          maxLength={500}
          rows={3}
          className="mt-2 w-full rounded-2xl border border-slate-300 px-3 py-3 text-base"
        />
        {error ? <p className="mt-3 text-sm text-red-700">{error}</p> : null}
        <button type="submit" disabled={pending} className={`mt-6 flex h-14 w-full items-center justify-center rounded-2xl text-base font-semibold text-white ${accent}`}>
          {pending ? "Saving…" : "Submit"}
        </button>
      </form>
    </main>
  );
}
