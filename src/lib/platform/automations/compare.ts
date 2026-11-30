import { introActions, leaveActions, overdueActions, overdueEligible, reminderDate, type IntroShadow, type InvoiceShadow, type LeaveShadow } from "@/lib/platform/automations/flows";
import type { CompareRow, PlannedAction } from "@/lib/platform/automations/types";

function did(actions: readonly PlannedAction[], type: PlannedAction["type"]): boolean {
  return actions.some((action) => action.type === type);
}

export function compareInvoice(row: InvoiceShadow, asOf: string): CompareRow {
  const would = did(overdueActions(row, asOf), "email");
  const eligible = overdueEligible(row, asOf);
  const due = reminderDate(row.issueDate) ?? "unknown";
  if (eligible && row.reminderSent) {
    return { id: row.id, flow: "invoice-overdue-reminder", engine: "would not email again", observed: "reminder send is ticked", match: true, reason: `Already reminded. Issue date plus 45 days was ${due}.` };
  }
  if (would && !row.reminderSent) {
    return { id: row.id, flow: "invoice-overdue-reminder", engine: "would email", observed: "reminder send is still clear", match: false, reason: `Issue date plus 45 days is ${due}, before ${asOf.slice(0, 10)}, and the PM email is present. Make has not ticked reminder send.` };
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
  if (row.outcome === "complete" && !row.rework) {
    const match = observed === "Complete" && draft;
    return { id: row.id, flow: "leave-completion-decision", engine: "would draft a tax invoice and mark complete", observed: observed || "blank", match, reason: match ? "Completion matches." : "Shadow would draft the invoice and mark the job Complete." };
  }
  if (row.outcome === "complete" && row.rework) {
    const match = observed === "Complete" && !draft;
    return { id: row.id, flow: "leave-completion-decision", engine: "would complete without a draft", observed: observed || "blank", match, reason: match ? "Rework completion matches." : "A rework completion does not draft another invoice." };
  }
  const match = observed !== "Complete" && !draft;
  return { id: row.id, flow: "leave-completion-decision", engine: "would keep the job open", observed: observed || "blank", match, reason: match ? "A return visit stays open." : "A return visit should not be marked Complete." };
}
