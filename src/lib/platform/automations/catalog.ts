export type AutomationCard = {
  id: string;
  name: string;
  makeScenarioId: string;
  schedule: string;
  hookPrefix: string;
  why: string;
  mapping: string[];
};

export const automations: readonly AutomationCard[] = [
  {
    id: "invoice-overdue-reminder",
    name: "Invoice overdue reminder",
    makeScenarioId: "5463781 / 7889255",
    schedule: "Daily",
    hookPrefix: "none",
    why: "It only decides to email a property manager. It does not create a document.",
    mapping: [
      "Status equals Sent (Final Tax Invoice).",
      "Reminder date is the issue date plus 45 days. Make stores that date at 00:00 UTC and sends on that day.",
      "reminder send is clear, and PM Email exists.",
      "Would email the PM and bcc the brand inbox, then tick reminder send.",
    ],
  },
  {
    id: "intro-email-decision",
    name: "New job intro email",
    makeScenarioId: "8728051",
    schedule: "Daily at 08:00 Melbourne",
    hookPrefix: "none",
    why: "The send decision is a queued status, a description, and one tenant email.",
    mapping: [
      "Intro Email status equals queued.",
      "The confirmed payload has a description.",
      "The first tenant email contains @. One email per job.",
      "Subject is Repair Request At {address} – {brand}.",
    ],
  },
  {
    id: "leave-completion-decision",
    name: "Leave completion decision",
    makeScenarioId: "8699248",
    schedule: "When Leave is submitted",
    hookPrefix: "withheld",
    why: "Only the complete versus return decision is ported. The live scenario is not replayed.",
    mapping: [
      "outcome complete: mark the job Mark as Job Finish and set Completed At. No tax invoice is drafted here.",
      "A rework uses the same job write. The voucher path is separate and is not run.",
      "outcome return: set the open visit to Return visit needed. The job status stays as it is.",
    ],
  },
  {
    id: "schedule-calendar",
    name: "Scheduled reminder and calendar",
    makeScenarioId: "5465627 / 7835663",
    schedule: "Every 6 hours when a job is updated",
    hookPrefix: "none",
    why: "It would create or update a calendar event and, on the first legacy send, email the property manager. Nothing is sent.",
    mapping: [
      "A scheduled date is required. The split uses Google Calendar Event ID, not the calendar search.",
      "No event id: create {address}_Schedule Created. End is the scheduled end, or the start plus one hour.",
      "Event id stored: update {address}_Schedule Updated. No legacy email.",
      "Location is the full address. The description adds maps, job contacts, the work text, priority, Depart, Leave, Photos, and the Notion job. That is richer than Make.",
      "Emoro is calendar colour 6 (Tangerine). Emporo is colour 9 (Blueberry). A popup reminder is 60 minutes before the start.",
      "A signed site hook can plan the same job when Scheduled Date changes. It does not call Notion, Google, or Make.",
      "Legacy email only when there is no Email Thread ID. Emoro also requires Scheduled Email Send to be clear.",
      "That email goes to the PM or customer email, then stores the event id and ticks Scheduled Email Send.",
    ],
  },
];

export const laterFlows = [
  "Tax invoice button scenarios. They copy a Google Doc.",
  "Moving the invoice PDF into the job folder.",
  "Aftercare reminder email.",
  "Depart and new-job webhooks last, because they create records.",
];
