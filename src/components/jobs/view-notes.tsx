"use client";

import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { JobsClientError, postJobs } from "@/components/jobs/api";
import { NoteReminderFields } from "@/components/jobs/note-reminders";
import { BackLink, JobsButton, JobsLink, Screen, Spinner, fieldClass } from "@/components/jobs/ui";
import { filterViewNotes, jobLink, noteDay, noteDeleteWidth, noteSwipeEnd, noteSwipeOffset, type NoteKindFilter, type ViewNote } from "@/lib/jobs-app/note-list";
import type { NoteJob } from "@/lib/jobs-app/note-groups";
import { reminderFallbackTitle, reminderLabel, remindersHaveDates, type NoteReminder } from "@/lib/jobs-app/note-reminders";

const kinds: Array<[NoteKindFilter, string]> = [
  ["all", "All"],
  ["job", "Job notes"],
  ["chore", "Chore"],
  ["opportunity", "Opportunities"],
  ["reminders", "Reminders"],
];

function remindLabel(note: ViewNote): string {
  const [year, month, date] = note.remindOn.split("-");
  if (!year || !month || !date) return shownDate(note);
  return `${date}/${month}/${year}`;
}

function NoteCard({
  note,
  label,
  revealed,
  onOpen,
  onReveal,
  onAskDelete,
}: {
  note: ViewNote;
  label: string;
  revealed: boolean;
  onOpen: () => void;
  onReveal: (id: string) => void;
  onAskDelete: (id: string) => void;
}) {
  const start = useRef<{ x: number; y: number; axis: "" | "x" | "y" } | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const moved = useRef(false);
  const offset = drag ?? (revealed ? -noteDeleteWidth : 0);

  function down(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    start.current = { x: event.clientX, y: event.clientY, axis: "" };
    moved.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function move(event: ReactPointerEvent<HTMLDivElement>) {
    const gesture = start.current;
    if (!gesture) return;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    if (!gesture.axis) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      gesture.axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
    }
    if (gesture.axis !== "x") return;
    moved.current = true;
    setDrag(noteSwipeOffset({ dx, open: revealed }));
  }

  function up() {
    const gesture = start.current;
    start.current = null;
    if (!gesture || gesture.axis !== "x") {
      setDrag(null);
      return;
    }
    const next = noteSwipeEnd(drag ?? (revealed ? -noteDeleteWidth : 0));
    setDrag(null);
    onReveal(next === "open" ? note.id : "");
  }

  return (
    <div className="relative overflow-hidden rounded-2xl" data-note-row="">
      <div className="absolute inset-y-0 left-0 w-0 overflow-hidden" data-note-later="" aria-hidden="true" />
      <button
        type="button"
        className="absolute inset-y-0 right-0 flex w-[5.5rem] items-center justify-center bg-red-600 text-base font-semibold text-white"
        onClick={() => onAskDelete(note.id)}
      >
        Delete
      </button>
      <div
        className="relative bg-white"
        style={{ transform: `translateX(${offset}px)`, touchAction: "pan-y" }}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
      >
        <button
          type="button"
          onClick={() => {
            if (moved.current) return;
            if (revealed) {
              onReveal("");
              return;
            }
            onOpen();
          }}
          className="flex min-h-16 w-full flex-col items-start justify-center border border-black px-4 py-3 text-left"
        >
          <span className="text-base font-semibold">{note.title || "Note"}</span>
          <span className="text-sm">{label}</span>
          {note.reminders.length > 0 ? <span className="text-sm">{note.reminders.map((reminder) => reminderLabel(reminder)).join(" · ")}</span> : null}
        </button>
      </div>
    </div>
  );
}

function OpenNote({
  note,
  address,
  link,
  onBack,
  onSaved,
}: {
  note: ViewNote;
  address: string;
  link: { href: string; label: string } | null;
  onBack: () => void;
  onSaved: (reminders: NoteReminder[]) => void;
}) {
  const router = useRouter();
  const [reminders, setReminders] = useState(note.reminders);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");

  async function save() {
    if (busy) return;
    if (!remindersHaveDates(reminders)) {
      setError("Add a date for each reminder.");
      setSaved("");
      return;
    }
    setBusy(true);
    setError("");
    setSaved("");
    try {
      const result = await postJobs<{ reminders: NoteReminder[]; calendar?: string }>("/jobs/api/notes/reminders", {
        id: note.id,
        reminders,
        address,
      });
      const next = Array.isArray(result.reminders) ? result.reminders : reminders;
      setReminders(next);
      onSaved(next);
      setSaved(result.calendar === "synced" ? "Saved" : "Saved. The calendar was not updated.");
    } catch (reason) {
      if (reason instanceof JobsClientError && reason.status === 401) {
        router.push("/jobs/login");
        return;
      }
      setError(reason instanceof JobsClientError ? reason.message : "The reminder could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen title="Note" back={<button type="button" onClick={onBack} className="min-h-11 text-base font-semibold underline">Back</button>}>
      <p className="text-sm font-semibold">{note.type === "chore" ? "Chore" : note.type === "opportunity" ? "Opportunity" : "Job note"} · {shownDate(note)}</p>
      <p className="whitespace-pre-wrap text-base">{note.body}</p>
      {link ? <JobsLink href={link.href} variant="outline">{link.label}</JobsLink> : <p className="text-base">Not job-related.</p>}
      <NoteReminderFields reminders={reminders} onChange={setReminders} fallbackTitle={reminderFallbackTitle(note.title)} />
      {error ? <p role="alert" className="text-base">{error}</p> : null}
      {saved ? <p className="text-base">{saved}</p> : null}
      <JobsButton type="button" disabled={busy} onClick={() => void save()}>
        {busy ? "Saving" : "Save reminders"}
      </JobsButton>
    </Screen>
  );
}

function shownDate(note: ViewNote): string {
  const day = noteDay(note);
  const [year, month, date] = day.split("-");
  if (!year || !month || !date) return "";
  return `${date}/${month}/${year}`;
}

export function ViewNotesScreen() {
  const router = useRouter();
  const requestedNote = useSearchParams().get("note") ?? "";
  const [notes, setNotes] = useState<ViewNote[] | null>(null);
  const [jobs, setJobs] = useState<NoteJob[]>([]);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<NoteKindFilter>("all");
  const [week, setWeek] = useState(false);
  const [openId, setOpenId] = useState("");
  const [revealed, setRevealed] = useState("");
  const [askDelete, setAskDelete] = useState("");
  const [hiding, setHiding] = useState(false);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const [listed, loaded] = await Promise.all([
          fetch("/jobs/api/notes/list", { headers: { accept: "application/json" }, cache: "no-store" }).then(async (response) => {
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
  const [linkedNote, setLinkedNote] = useState("");
  if (requestedNote && requestedNote !== linkedNote && notes?.some((note) => note.id === requestedNote)) {
    setLinkedNote(requestedNote);
    setOpenId(requestedNote);
  }

  const shown = useMemo(
    () => (notes ? filterViewNotes(notes, { kind, thisWeek: week, query, now: new Date(), jobs }) : []),
    [notes, kind, week, query, jobs],
  );
  const open = shown.find((note) => note.id === openId) ?? notes?.find((note) => note.id === openId) ?? null;

  async function confirmDelete() {
    if (!askDelete || hiding) return;
    setHiding(true);
    setError("");
    try {
      const response = await fetch("/jobs/api/notes/hide", {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ id: askDelete }),
      });
      const data = (await response.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
      if (response.status === 401) {
        router.push("/jobs/login");
        return;
      }
      if (!response.ok || !data || data.ok === false) {
        setError(data?.message || "The note could not be hidden.");
        return;
      }
      const removed = askDelete;
      setNotes((current) => (current ? current.filter((note) => note.id !== removed) : current));
      setAskDelete("");
      setRevealed("");
      if (openId === removed) setOpenId("");
    } catch {
      setError("The note could not be hidden.");
    } finally {
      setHiding(false);
    }
  }

  if (notes === null && !error) {
    return (
      <Screen title="View notes" back={<BackLink href="/jobs/note" />}>
        <Spinner label="Loading notes" />
      </Screen>
    );
  }

  if (open) {
    const link = jobLink(open, jobs);
    const address = jobs.find((job) => job.jobId.replace(/-/g, "") === open.jobId.replace(/-/g, ""))?.address ?? "";
    return (
      <OpenNote
        key={open.id}
        note={open}
        address={address}
        link={link}
        onBack={() => setOpenId("")}
        onSaved={(reminders) => {
          setNotes((current) => (current ? current.map((item) => (item.id === open.id ? { ...item, reminders } : item)) : current));
        }}
      />
    );
  }

  return (
    <Screen title="View notes" back={<BackLink href="/jobs/note" />}>
      <div
        className="flex flex-col gap-4"
        onPointerDown={(event) => {
          const target = event.target;
          if (!(target instanceof Element) || target.closest("[data-note-row]")) return;
          setRevealed("");
        }}
      >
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
            aria-pressed={kind === value}
            onClick={() => setKind(value)}
            className={`choice-btn min-h-11 rounded-full border border-black px-4 text-sm font-semibold ${kind === value ? "choice-on bg-black text-white" : "bg-white"}`}
          >
            {label}
          </button>
        ))}
        <button
          type="button"
          aria-pressed={week}
          onClick={() => setWeek((current) => !current)}
          className={`choice-btn min-h-11 rounded-full border border-black px-4 text-sm font-semibold ${week ? "choice-on bg-black text-white" : "bg-white"}`}
        >
          This week
        </button>
      </div>
      {shown.length === 0 ? <p className="text-base">No notes to show.</p> : null}
      <div className="flex flex-col gap-2">
        {shown.map((note) => {
          const link = jobLink(note, jobs);
          return (
            <NoteCard
              key={note.id}
              note={note}
              label={
                note.type === "opportunity"
                  ? `Opportunity · ${remindLabel(note)}`
                  : `${note.type === "chore" ? "Chore" : link?.label || "Job note"} · ${shownDate(note)}`
              }
              revealed={revealed === note.id}
              onOpen={() => setOpenId(note.id)}
              onReveal={setRevealed}
              onAskDelete={setAskDelete}
            />
          );
        })}
      </div>
      </div>
      {askDelete ? (
        <div role="alertdialog" aria-labelledby="delete-note-title" className="fixed inset-0 z-20 flex items-end bg-black/40 p-4">
          <div className="flex w-full flex-col gap-3 rounded-2xl bg-white p-4">
            <h2 id="delete-note-title" className="text-lg font-semibold">Delete this note?</h2>
            <JobsButton type="button" disabled={hiding} onClick={() => void confirmDelete()}>
              {hiding ? "Deleting" : "Delete"}
            </JobsButton>
            <JobsButton type="button" variant="outline" disabled={hiding} onClick={() => setAskDelete("")}>
              Cancel
            </JobsButton>
          </div>
        </div>
      ) : null}
    </Screen>
  );
}
