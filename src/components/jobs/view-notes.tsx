"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { BackLink, JobsLink, Screen, Spinner, fieldClass } from "@/components/jobs/ui";
import { filterViewNotes, jobLink, noteDay, type NoteKindFilter, type ViewNote } from "@/lib/jobs-app/note-list";
import type { NoteJob } from "@/lib/jobs-app/note-groups";

const kinds: Array<[NoteKindFilter, string]> = [
  ["all", "All"],
  ["job", "Job notes"],
  ["chore", "Chore"],
];

function shownDate(note: ViewNote): string {
  const day = noteDay(note);
  const [year, month, date] = day.split("-");
  if (!year || !month || !date) return "";
  return `${date}/${month}/${year}`;
}

export function ViewNotesScreen() {
  const router = useRouter();
  const [notes, setNotes] = useState<ViewNote[] | null>(null);
  const [jobs, setJobs] = useState<NoteJob[]>([]);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<NoteKindFilter>("all");
  const [week, setWeek] = useState(false);
  const [openId, setOpenId] = useState("");

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const [listed, loaded] = await Promise.all([
          fetch("/jobs/api/notes/list", { headers: { accept: "application/json" } }).then(async (response) => {
            const data = (await response.json().catch(() => null)) as { ok?: boolean; notes?: ViewNote[]; message?: string } | null;
            if (response.status === 401) throw new JobsClientError(401, "unauthorized", "Sign in again.");
            if (!response.ok || !data || data.ok === false || !Array.isArray(data.notes)) {
              throw new JobsClientError(response.status, "upstream", data?.message ?? "The notes could not be read.");
            }
            return data.notes;
          }),
          postJobs<{ jobs: NoteJob[] }>("/jobs/api/notes/jobs", {}).catch(() => ({ jobs: [] as NoteJob[] })),
        ]);
        if (!live) return;
        setNotes(listed);
        setJobs(loaded.jobs);
      } catch (reason) {
        if (!live) return;
        if (reason instanceof JobsClientError && reason.status === 401) {
          router.push("/jobs/login");
          return;
        }
        setError(reason instanceof JobsClientError ? reason.message : "The notes could not be read.");
        setNotes([]);
      }
    })();
    return () => {
      live = false;
    };
  }, [router]);

  const shown = useMemo(
    () => (notes ? filterViewNotes(notes, { kind, thisWeek: week, query, now: new Date(), jobs }) : []),
    [notes, kind, week, query, jobs],
  );
  const open = shown.find((note) => note.id === openId) ?? notes?.find((note) => note.id === openId) ?? null;

  if (notes === null && !error) {
    return (
      <Screen title="View notes" back={<BackLink href="/jobs/note" />}>
        <Spinner label="Loading notes" />
      </Screen>
    );
  }

  if (open) {
    const link = jobLink(open, jobs);
    return (
      <Screen title="Note" back={<button type="button" onClick={() => setOpenId("")} className="min-h-11 text-base font-semibold underline">Back</button>}>
        <p className="text-sm font-semibold">{open.type === "chore" ? "Chore" : "Job note"} · {shownDate(open)}</p>
        <p className="whitespace-pre-wrap text-base">{open.body}</p>
        {link ? <JobsLink href={link.href} variant="outline">{link.label}</JobsLink> : <p className="text-base">Not job-related.</p>}
      </Screen>
    );
  }

  return (
    <Screen title="View notes" back={<BackLink href="/jobs/note" />}>
      {error ? <p role="alert" className="rounded-2xl border border-black px-4 py-3 text-base">{error}</p> : null}
      <input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Keyword, address, or job"
        aria-label="Search notes"
        className={fieldClass}
      />
      <div className="flex flex-wrap gap-2">
        {kinds.map(([value, label]) => (
          <button
            key={value}
            type="button"
            onClick={() => setKind(value)}
            className={`min-h-11 rounded-full border border-black px-4 text-sm font-semibold ${kind === value ? "bg-black text-white" : "bg-white"}`}
          >
            {label}
          </button>
        ))}
        <button
          type="button"
          onClick={() => setWeek((current) => !current)}
          className={`min-h-11 rounded-full border border-black px-4 text-sm font-semibold ${week ? "bg-black text-white" : "bg-white"}`}
        >
          This week
        </button>
      </div>
      {shown.length === 0 ? <p className="text-base">No notes to show.</p> : null}
      <div className="flex flex-col gap-2">
        {shown.map((note) => {
          const link = jobLink(note, jobs);
          return (
            <button
              key={note.id}
              type="button"
              onClick={() => setOpenId(note.id)}
              className="flex min-h-16 w-full flex-col items-start justify-center rounded-2xl border border-black px-4 py-3 text-left"
            >
              <span className="text-base font-semibold">{note.title || "Note"}</span>
              <span className="text-sm">{note.type === "chore" ? "Chore" : link?.label || "Job note"} · {shownDate(note)}</span>
            </button>
          );
        })}
      </div>
    </Screen>
  );
}
