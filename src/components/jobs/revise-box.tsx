"use client";

import { useState } from "react";
import { JobsButton, fieldClass } from "@/components/jobs/ui";

type SpeechRecognition = {
  lang: string;
  start: () => void;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
};

export function ReviseBox({
  busy,
  rounds,
  tone = "jobs",
  onRevise,
}: {
  busy: boolean;
  rounds: number;
  tone?: "jobs" | "desk";
  onRevise: (message: string) => void;
}) {
  const desk = tone === "desk";
  const [text, setText] = useState("");
  function dictate() {
    const recognition = (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognition }).webkitSpeechRecognition;
    if (!recognition) return;
    const session = new recognition();
    session.lang = "en-AU";
    session.onresult = (event) => {
      const said = event.results[0]?.[0]?.transcript ?? "";
      if (said) setText((current) => `${current}${current ? " " : ""}${said}`);
    };
    session.start();
  }
  return (
    <div className={desk ? "flex flex-col gap-2" : "flex flex-col gap-3 rounded-2xl border border-black p-3"}>
      <p className={desk ? "text-xs font-medium text-slate-500" : "text-lg font-semibold"}>Revise</p>
      {rounds > 0 ? <p className="text-sm">{rounds} revision{rounds === 1 ? "" : "s"}</p> : null}
      <label className={desk ? "flex flex-col gap-1 text-xs font-medium text-slate-500" : "flex flex-col gap-2 text-base"}>
        Tell the draft what to change
        <textarea value={text} onChange={(event) => setText(event.target.value)} rows={3} className={desk ? "rounded-xl border border-slate-200 px-3 py-2 text-sm text-slate-900" : `${fieldClass} py-3`} placeholder="This point is weak, improve it" />
      </label>
      <div className="flex flex-col gap-2">
        {desk ? <button type="button" className="w-fit text-sm font-semibold text-slate-900 underline disabled:text-slate-400" disabled={busy} onClick={dictate}>Dictate</button> : <JobsButton type="button" variant="outline" disabled={busy} onClick={dictate}>Dictate</JobsButton>}
        {desk ? <button type="button" className="w-fit text-sm font-semibold text-slate-900 underline disabled:text-slate-400" disabled={busy || !text.trim()} onClick={() => { const message = text.trim(); setText(""); onRevise(message); }}>Rewrite</button> : <JobsButton type="button" disabled={busy || !text.trim()} onClick={() => { const message = text.trim(); setText(""); onRevise(message); }}>Rewrite</JobsButton>}
      </div>
    </div>
  );
}
