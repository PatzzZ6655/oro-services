"use client";

import { ActionHint } from "@/components/jobs/action-hint";
import type { Situation } from "@/lib/jobs-app/situation";
import type { ActionHintId } from "@/lib/job-action-hints";

const choices: { id: Situation; label: string; hint: ActionHintId }[] = [
  { id: "tenant", label: "Tenant", hint: "situationTenant" },
  { id: "vacant", label: "Vacant, collect key", hint: "situationVacant" },
  { id: "landlord", label: "Owner direct", hint: "situationLandlord" },
];

export function SituationPicker({
  situation,
  emergency,
  onSituation,
  onEmergency,
}: {
  situation: Situation;
  emergency: boolean;
  onSituation: (value: Situation) => void;
  onEmergency: (value: boolean) => void;
}) {
  const chip = (on: boolean) =>
    `choice-btn min-h-12 rounded-2xl border px-4 text-left text-base font-semibold ${on ? "choice-on border-black bg-black text-white" : "border-black bg-white text-black"}`;
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="text-base font-semibold">Who are we contacting?</legend>
      <div className="grid grid-cols-1 gap-2" role="radiogroup">
        {choices.map((choice) => (
          <span key={choice.id} className="flex flex-col gap-1">
            <button type="button" role="radio" aria-checked={situation === choice.id} className={chip(situation === choice.id)} onClick={() => onSituation(choice.id)}>
              {choice.label}
            </button>
            <ActionHint id={choice.hint} />
          </span>
        ))}
      </div>
      <label className={`flex min-h-12 items-center gap-3 rounded-2xl border px-4 text-base font-semibold ${emergency ? "border-rose-700 bg-rose-50 text-rose-950" : "border-black bg-white"}`}>
        <input type="checkbox" className="h-6 w-6 accent-rose-700" checked={emergency} onChange={(event) => onEmergency(event.target.checked)} />
        Emergency, phone or SMS only
      </label>
      <ActionHint id="situationEmergency" />
    </fieldset>
  );
}
