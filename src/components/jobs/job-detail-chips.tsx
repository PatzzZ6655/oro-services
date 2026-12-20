"use client";

import { emptyJobDetails, type JobDetails, type WorkArea, type WorkSpan, type WorkVisits } from "@/lib/jobs-app/job-details";

const chip = (on: boolean) =>
  `choice-btn min-h-11 rounded-full border px-4 text-base font-semibold ${on ? "choice-on border-black bg-black text-white" : "border-black bg-white text-black"}`;

function Group<T extends string>({ label, value, options, onPick }: { label: string; value: T; options: { id: T; label: string }[]; onPick: (id: T) => void }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-base">{label}</p>
      <div className="flex flex-wrap gap-2" role="group" aria-label={label}>
        {options.map((option) => (
          <button key={option.id} type="button" aria-pressed={value === option.id} className={chip(value === option.id)} onClick={() => onPick(option.id)}>
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function JobDetailChips({ value = emptyJobDetails, onChange }: { value?: JobDetails; onChange: (next: JobDetails) => void }) {
  function pick<K extends keyof JobDetails>(key: K, option: JobDetails[K]) {
    onChange({ ...value, [key]: value[key] === option ? "" : option });
  }
  return (
    <div className="flex flex-col gap-4">
      <Group<WorkArea>
        label="Work area"
        value={value.area}
        options={[
          { id: "inside", label: "Inside" },
          { id: "outside", label: "Outside" },
          { id: "roof", label: "On the roof" },
          { id: "both", label: "Inside and outside" },
        ]}
        onPick={(id) => pick("area", id)}
      />
      <Group<WorkSpan>
        label="Estimated time"
        value={value.time}
        options={[
          { id: "hours", label: "1–2 hours" },
          { id: "half", label: "Half a day" },
          { id: "day", label: "1 day" },
          { id: "days", label: "A few days" },
          { id: "inspect", label: "Inspect first" },
          { id: "quote", label: "Quote first" },
        ]}
        onPick={(id) => {
          if (id === "quote") {
            onChange({ ...value, time: value.time === "quote" ? "" : "quote", visits: "" });
            return;
          }
          pick("time", id);
        }}
      />
      {value.time === "quote" ? null : <Group<WorkVisits>
        label="Visits"
        value={value.visits}
        options={[
          { id: "1", label: "1" },
          { id: "2", label: "2" },
          { id: "3", label: "3+" },
          { id: "inspect", label: "Inspect first" },
        ]}
        onPick={(id) => pick("visits", id)}
      />}
    </div>
  );
}
