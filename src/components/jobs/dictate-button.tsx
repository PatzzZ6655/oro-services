"use client";

import { useEffect, useRef, useState } from "react";
import { JobsButton } from "@/components/jobs/ui";
import {
  dictationFailMessage,
  isPhoneDictation,
  speechErrorKind,
  speechRecognitionCtor,
  type BrowserSpeechRecognition,
} from "@/lib/jobs-app/dictation";

export function DictateButton({
  desk = false,
  disabled = false,
  onText,
}: {
  desk?: boolean;
  disabled?: boolean;
  onText: (text: string) => void;
}) {
  const [phone, setPhone] = useState(false);
  const [listening, setListening] = useState(false);
  const [note, setNote] = useState("");
  const session = useRef<BrowserSpeechRecognition | null>(null);
  const onTextRef = useRef(onText);
  onTextRef.current = onText;

  useEffect(() => {
    setPhone(isPhoneDictation());
    return () => stopSession(session);
  }, []);

  if (phone) return null;

  function stop() {
    stopSession(session);
    setListening(false);
  }

  function start() {
    setNote("");
    const Recognition = speechRecognitionCtor();
    if (!Recognition) {
      setNote(dictationFailMessage("unsupported"));
      return;
    }
    stopSession(session);
    const heard = new Recognition();
    heard.lang = "en-AU";
    heard.continuous = true;
    heard.interimResults = false;
    heard.onresult = (event) => {
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (!result || result.isFinal === false) continue;
        const said = result[0]?.transcript?.trim() ?? "";
        if (said) onTextRef.current(said);
      }
    };
    heard.onerror = (event) => {
      const kind = speechErrorKind(event.error ?? "");
      if (kind === "ignore") return;
      setNote(dictationFailMessage(kind));
      setListening(false);
    };
    heard.onend = () => {
      if (session.current !== heard) return;
      session.current = null;
      setListening(false);
    };
    session.current = heard;
    try {
      heard.start();
      setListening(true);
    } catch {
      session.current = null;
      setListening(false);
      setNote(dictationFailMessage("failed"));
    }
  }

  const label = listening ? "Listening… tap to stop" : "Dictate";
  return (
    <div className="flex flex-col gap-1">
      {desk ? (
        <button
          type="button"
          className="w-fit text-sm font-semibold text-slate-900 underline disabled:text-slate-400"
          disabled={disabled}
          aria-pressed={listening}
          onClick={() => (listening ? stop() : start())}
        >
          {label}
        </button>
      ) : (
        <JobsButton type="button" variant="outline" disabled={disabled} aria-pressed={listening} onClick={() => (listening ? stop() : start())}>
          {label}
        </JobsButton>
      )}
      {listening ? <p className={desk ? "text-sm text-slate-900" : "text-base"} aria-live="polite">Listening</p> : null}
      {note ? <p className={desk ? "text-sm text-slate-900" : "text-base"} role="status">{note}</p> : null}
    </div>
  );
}

function stopSession(session: { current: BrowserSpeechRecognition | null }) {
  const heard = session.current;
  session.current = null;
  if (!heard) return;
  heard.onresult = null;
  heard.onerror = null;
  heard.onend = null;
  try {
    heard.stop();
  } catch {
    try {
      heard.abort();
    } catch {
      // Recognition already finished.
    }
  }
}
