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
  onRevise,
}: {
  busy: boolean;
  rounds: number;
  onRevise: (message: string) => void;
}) {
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
    <div className="flex flex-col gap-3 rounded-2xl border border-black p-3">
      <p className="text-lg font-semibold">Revise</p>
      {rounds > 0 ? <p className="text-sm">{rounds} revision{rounds === 1 ? "" : "s"}</p> : null}
      <label className="flex flex-col gap-2 text-base">
        Tell the draft what to change
        <textarea value={text} onChange={(event) => setText(event.target.value)} rows={3} className={`${fieldClass} py-3`} placeholder="This point is weak, improve it" />
      </label>
      <div className="flex flex-col gap-2">
        <JobsButton type="button" variant="outline" disabled={busy} onClick={dictate}>
          Dictate
        </JobsButton>
        <JobsButton
          type="button"
          disabled={busy || !text.trim()}
          onClick={() => {
            const message = text.trim();
            setText("");
            onRevise(message);
          }}
        >
          Rewrite
        </JobsButton>
      </div>
    </div>
  );
}
