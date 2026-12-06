"use client";

import type { Situation } from "@/lib/jobs-app/situation";

const choices: { id: Situation; label: string }[] = [
  { id: "tenant", label: "Tenant" },
  { id: "vacant", label: "Vacant, collect key" },
  { id: "landlord", label: "Landlord" },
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
    `min-h-12 rounded-2xl border px-4 text-left text-base font-semibold ${on ? "border-black bg-black text-white" : "border-black bg-white text-black"}`;
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="text-base font-semibold">Who are we contacting?</legend>
      <div className="grid grid-cols-1 gap-2" role="radiogroup">
        {choices.map((choice) => (
          <button key={choice.id} type="button" role="radio" aria-checked={situation === choice.id} className={chip(situation === choice.id)} onClick={() => onSituation(choice.id)}>
            {choice.label}
          </button>
        ))}
      </div>
      <label className={`flex min-h-12 items-center gap-3 rounded-2xl border px-4 text-base font-semibold ${emergency ? "border-rose-700 bg-rose-50 text-rose-950" : "border-black bg-white"}`}>
        <input type="checkbox" className="h-6 w-6 accent-rose-700" checked={emergency} onChange={(event) => onEmergency(event.target.checked)} />
        Emergency, phone or SMS only
      </label>
    </fieldset>
  );
}
