"use client";

import { dateTimeFieldClass, fieldClass } from "@/components/jobs/ui";
import { noteReminderId, noteReminderLimit, type NoteReminder } from "@/lib/jobs-app/note-reminders";

export function NoteReminderFields({
  reminders,
  onChange,
  fallbackTitle,
}: {
  reminders: NoteReminder[];
  onChange: (next: NoteReminder[]) => void;
  fallbackTitle: string;
}) {
  return (
    <div className="mt-3 flex flex-col gap-2">
      <p className="text-sm font-semibold">Reminders</p>
      {reminders.map((reminder) => (
        <div key={reminder.id} className="flex flex-col gap-2 rounded-2xl border border-black p-3">
          <label className="flex flex-col gap-1 text-sm">
            Title
            <input
              value={reminder.title}
              onChange={(event) => onChange(reminders.map((item) => (item.id === reminder.id ? { ...item, title: event.target.value } : item)))}
              className={fieldClass}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Date
            <input
              type="date"
              value={reminder.date}
              onChange={(event) => onChange(reminders.map((item) => (item.id === reminder.id ? { ...item, date: event.target.value } : item)))}
              className={dateTimeFieldClass}
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            Time, optional
            <input
              type="time"
              value={reminder.time}
              onChange={(event) => onChange(reminders.map((item) => (item.id === reminder.id ? { ...item, time: event.target.value } : item)))}
              className={dateTimeFieldClass}
            />
          </label>
          <button type="button" className="min-h-11 text-left text-sm underline" onClick={() => onChange(reminders.filter((item) => item.id !== reminder.id))}>
            Remove
          </button>
        </div>
      ))}
      {reminders.length < noteReminderLimit ? (
        <button
          type="button"
          className="min-h-11 text-left text-base underline"
          onClick={() => onChange([...reminders, { id: noteReminderId(), title: fallbackTitle, date: "", time: "", eventId: "" }])}
        >
          Add reminder
        </button>
      ) : null}
    </div>
  );
}
