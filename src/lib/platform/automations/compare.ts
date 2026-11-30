import { introActions, leaveActions, overdueActions, overdueEligible, reminderBeforeNow, reminderDate, type IntroShadow, type InvoiceShadow, type LeaveShadow } from "@/lib/platform/automations/flows";
import type { CompareRow, PlannedAction } from "@/lib/platform/automations/types";

function did(actions: readonly PlannedAction[], type: PlannedAction["type"]): boolean {
  return actions.some((action) => action.type === type);
}

export function compareInvoice(row: InvoiceShadow, asOf: string): CompareRow {
  const would = did(overdueActions(row, asOf), "email");
  const eligible = overdueEligible(row, asOf);
  const due = reminderDate(row.issueDate) ?? "unknown";
  if (row.reminderSent && reminderBeforeNow(row.issueDate, asOf)) {
    return { id: row.id, flow: "invoice-overdue-reminder", engine: "would not email again", observed: "reminder send is ticked", match: true, reason: `Already reminded. Issue date plus 45 days was ${due}, and the status at send was Sent (Final Tax Invoice).` };
  }
  if (would && !row.reminderSent) {
    return { id: row.id, flow: "invoice-overdue-reminder", engine: "would email", observed: "reminder send is still clear", match: false, reason: `Issue date plus 45 days is ${due}. That date at 00:00 UTC is before ${asOf}, and the PM email is present. Make has not ticked reminder send.` };
  }
  if (!eligible && row.reminderSent) {
    return { id: row.id, flow: "invoice-overdue-reminder", engine: "would not email", observed: "reminder send is ticked", match: false, reason: "Make recorded a reminder outside the shadow rule (status, date, or missing email)." };
  }
  return { id: row.id, flow: "invoice-overdue-reminder", engine: "would not email", observed: "reminder send is clear", match: true, reason: "Neither side would send." };
}

export function compareIntro(row: IntroShadow, observedStatus: string): CompareRow {
  const would = did(introActions(row), "email");
  const observed = observedStatus.trim().toLowerCase();
  if (would && observed === "sent") {
    return { id: row.id, flow: "intro-email-decision", engine: "would email", observed: "intro status sent", match: true, reason: "The queued job was sent." };
  }
  if (would && observed === "queued") {
    return { id: row.id, flow: "intro-email-decision", engine: "would email", observed: "intro status queued", match: false, reason: "The 08:00 flush has not marked this job sent yet." };
  }
  if (!would && observed === "sent" && row.status === "sent") {
    return { id: row.id, flow: "intro-email-decision", engine: "would not email again", observed: "intro status sent", match: true, reason: "Already sent, so this shadow run does not send another." };
  }
  if (!would && observed === "sent") {
    return { id: row.id, flow: "intro-email-decision", engine: "would not email", observed: "intro status sent", match: false, reason: "Make sent an intro the shadow filters would skip." };
  }
  return { id: row.id, flow: "intro-email-decision", engine: would ? "would email" : "would not email", observed: `intro status ${observed || "blank"}`, match: !would, reason: would ? "Waiting on the flush." : "No queued intro with a description and an email." };
}

export function compareLeave(row: LeaveShadow): CompareRow {
  const actions = leaveActions(row);
  const draft = did(actions, "doc-generate");
  const observed = row.observedStatus.trim();
  if (row.outcome === "complete") {
    const match = observed === "Mark as Job Finish" && !draft;
    return { id: row.id, flow: "leave-completion-decision", engine: "would mark the job finish and set Completed At", observed: observed || "blank", match, reason: match ? "Completion matches." : "Shadow would mark the job Mark as Job Finish and set Completed At. It does not draft a tax invoice." };
  }
  const finishesJob = actions.some((action) => action.payload.field === "Status");
  const match = !finishesJob && !draft && observed !== "Mark as Job Finish";
  return { id: row.id, flow: "leave-completion-decision", engine: "would mark the visit return visit needed", observed: observed || "blank", match, reason: match ? "A return visit leaves the job status unchanged." : "A return visit should not mark the job finish." };
}
