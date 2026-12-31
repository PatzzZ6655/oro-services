"use client";

import type { JobWorkspaceSection } from "@/lib/jobs-app/job-workspace-route";

const sections = [
  { id: "work", label: "Work" },
  { id: "documents", label: "Documents" },
  { id: "contacts", label: "Contacts" },
] as const;

/** One shared layout for desktop and mobile; changing views is never a business action. */
export function JobWorkspaceNav({ current, onChange, documents, contacts, disabled = false }: {
  current: JobWorkspaceSection;
  onChange: (section: JobWorkspaceSection) => void;
  documents: number | null;
  contacts: number;
  disabled?: boolean;
}) {
  return (
    <nav aria-label="Job workspace" className="grid grid-cols-3 gap-1 rounded-xl border border-neutral-200 bg-neutral-50 p-1">
      {sections.map((item) => {
        const count = item.id === "documents" ? documents : item.id === "contacts" ? contacts : null;
        return (
          <button key={item.id} type="button" aria-pressed={current === item.id} aria-controls={`job-workspace-${item.id}`}
            disabled={disabled} onClick={() => onChange(item.id)}
            className={`min-h-11 rounded-lg px-1 text-sm font-semibold transition-colors disabled:opacity-50 focus-visible:outline focus-visible:outline-2 ${current === item.id ? "bg-black text-white" : "text-neutral-700 hover:bg-neutral-200 active:bg-neutral-200"}`}>
            {item.label}{count !== null && count > 0 ? ` (${count})` : ""}
          </button>
        );
      })}
    </nav>
  );
}
