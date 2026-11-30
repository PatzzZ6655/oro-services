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
];

export const laterFlows = [
  "Job scheduled reminder and calendar update. It writes a calendar event, so it stays later.",
  "Tax invoice button scenarios. They copy a Google Doc.",
  "Moving the invoice PDF into the job folder.",
  "Aftercare reminder email.",
  "Depart and new-job webhooks last, because they create records.",
];
