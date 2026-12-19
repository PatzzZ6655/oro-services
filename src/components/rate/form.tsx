"use client";

import { useState, type FormEvent } from "react";

const scores = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

export function RateForm({
  token,
  company,
  tone,
  staff = false,
  submitted = null,
}: {
  token: string;
  company: string;
  tone: "orange" | "blue";
  staff?: boolean;
  submitted?: { score: number; comment: string } | null;
}) {
  const [score, setScore] = useState<number | null>(null);
  const [comment, setComment] = useState("");
  const [done, setDone] = useState(Boolean(submitted));
  const [already, setAlready] = useState(Boolean(submitted));
  const [saved, setSaved] = useState(submitted);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const accent = tone === "orange" ? "bg-brand-orange" : "bg-brand-blue";
  const ink = tone === "orange" ? "text-brand-orange" : "text-brand-blue";

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (staff || done) return;
    if (score == null) {
      setError("Tap a score first.");
      return;
    }
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/rate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, score, comment }),
      });
      const body = (await response.json().catch(() => null)) as { message?: string; already?: boolean } | null;
      if (!response.ok) {
        setError(body?.message || "That did not save. Please try again.");
        return;
      }
      setAlready(Boolean(body?.already));
      setSaved({ score, comment });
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
        <h1 className="mt-3 text-2xl font-semibold text-brand-navy">{already ? "Already submitted. Thank you." : "Thanks. We've got it."}</h1>
        {saved ? <p className="mt-4 text-base text-slate-700">{saved.score}/10</p> : null}
        {saved?.comment.trim() ? <p className="mt-2 whitespace-pre-wrap text-base text-slate-700">{saved.comment}</p> : null}
      </main>
    );
  }

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col px-5 py-8">
      <p className={`text-sm font-semibold ${ink}`}>{company}</p>
      <h1 className="mt-3 text-2xl font-semibold text-brand-navy">How did we go?</h1>
      <p className="mt-2 text-sm text-slate-600">We may share your feedback with your property manager.</p>
      {staff ? (
        <p className="mt-4 rounded-2xl border border-slate-300 bg-slate-50 px-4 py-3 text-sm text-slate-700">
          Staff preview. Logged-in staff cannot submit a tenant rating.
        </p>
      ) : null}
      <form onSubmit={(event) => void submit(event)} className="mt-8">
        <div role="group" aria-label="Score from 0 to 10">
          <div className="grid grid-cols-6 gap-2">
            {scores.map((value) => (
              <button
                key={value}
                type="button"
                aria-label={String(value)}
                aria-pressed={score === value}
                disabled={staff}
                onClick={() => setScore(value)}
                className={`flex h-12 items-center justify-center rounded-2xl text-lg font-semibold ${score === value ? `${accent} text-white` : "border border-slate-300 bg-white text-slate-800"}`}
              >
                {value}
              </button>
            ))}
          </div>
          <div className="mt-2 flex justify-between text-xs text-slate-500">
            <span>Poor</span>
            <span>Excellent</span>
          </div>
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
          disabled={staff}
          className="mt-2 w-full rounded-2xl border border-slate-300 px-3 py-3 text-base"
        />
        {error ? <p className="mt-3 text-sm text-red-700">{error}</p> : null}
        <button type="submit" disabled={pending || staff} className={`mt-6 flex h-14 w-full items-center justify-center rounded-2xl text-base font-semibold text-white ${accent}`}>
          {pending ? "Saving…" : "Submit"}
        </button>
      </form>
    </main>
  );
}
