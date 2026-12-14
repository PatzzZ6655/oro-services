"use client";

import { ActionHint } from "@/components/jobs/action-hint";
import type { actionHints } from "@/lib/job-action-hints";

export function FlowCatch({
  title,
  primary,
  primaryHint,
  secondary,
  secondaryHint,
  busy,
  onPrimary,
  onSecondary,
}: {
  title: string;
  primary: string;
  primaryHint: keyof typeof actionHints;
  secondary: string;
  secondaryHint: keyof typeof actionHints;
  busy?: boolean;
  onPrimary: () => void;
  onSecondary: () => void;
}) {
  return (
    <section className="flex flex-col gap-2 rounded-2xl border border-black px-4 py-3">
      <p className="text-base font-semibold">{title}</p>
      <button type="button" disabled={busy} onClick={onPrimary} className="min-h-11 rounded-full bg-black px-4 text-left text-base font-semibold text-white disabled:opacity-40">{primary}</button>
      <ActionHint id={primaryHint} />
      <button type="button" disabled={busy} onClick={onSecondary} className="min-h-11 rounded-full border border-black px-4 text-left text-base font-semibold disabled:opacity-40">{secondary}</button>
      <ActionHint id={secondaryHint} />
    </section>
  );
}
