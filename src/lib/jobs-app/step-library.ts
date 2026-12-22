import { commonStatusLabels } from "@/lib/job-status/common-status";

/** Unified dismiss wording for every prompt and checklist item. */
export const skipLabel = "Skip";

export const stepSources = ["sms", "call", "calendar", "manual", "vacant", "field"] as const;
export type StepSource = (typeof stepSources)[number];

export const stepOutcomes = ["done", "skipped", "no_answer", "booked", "cancelled", "rescheduled", "sent"] as const;
export type StepOutcome = (typeof stepOutcomes)[number];

export const stepCategories = [
  "intake",
  "quoting",
  "contacting",
  "vacant",
  "neighbour",
  "onsite",
  "completion",
  "aftersales",
] as const;
export type StepCategory = (typeof stepCategories)[number];

export type SuggestedActionKind = "status" | "calendar" | "email" | "sms" | "call" | "field";

export type SuggestedAction = {
  id: string;
  kind: SuggestedActionKind;
  label: string;
  href: string;
  muted: boolean;
  muteReason: string;
};

export type StepDefinition = {
  key: string;
  category: StepCategory;
  label: string;
  defaultStatus: string;
  suggestedActions: readonly Omit<SuggestedAction, "href" | "muted" | "muteReason">[];
};

export type StepJobContext = {
  jobId: string;
  business: string;
  status: string;
  vacant?: boolean;
  contactState?: string;
  contactParty?: string;
  neighbour?: boolean;
  fence?: boolean;
  hasEmail?: boolean;
  hasPhone?: boolean;
  scheduled?: string;
  title?: string;
  address?: string;
};

export type NextStepSuggestion = {
  stepKey: string;
  label: string;
  defaultStatus: string;
  statusChoices: string[];
  actions: SuggestedAction[];
  moreActions: SuggestedAction[];
  mainline: "standard" | "vacant";
  noEmail: boolean;
};

const email = (id: string, label: string): Omit<SuggestedAction, "href" | "muted" | "muteReason"> => ({ id, kind: "email", label });
const sms = (id: string, label: string): Omit<SuggestedAction, "href" | "muted" | "muteReason"> => ({ id, kind: "sms", label });
const call = (id: string, label: string): Omit<SuggestedAction, "href" | "muted" | "muteReason"> => ({ id, kind: "call", label });
const calendar = (id: string, label: string): Omit<SuggestedAction, "href" | "muted" | "muteReason"> => ({ id, kind: "calendar", label });
const field = (id: string, label: string): Omit<SuggestedAction, "href" | "muted" | "muteReason"> => ({ id, kind: "field", label });

/** One editable library covering all 8 categories. */
export const stepLibrary: readonly StepDefinition[] = [
  { key: "confirm_job", category: "intake", label: "Confirm job and contacts", defaultStatus: "New Work Order", suggestedActions: [sms("sms-tenant", "Tenant SMS"), call("call-tenant", "Call tenant"), email("email-intro", "Intro email")] },
  { key: "intro_email", category: "intake", label: "Intro email", defaultStatus: "New Work Order", suggestedActions: [sms("sms-book", "First contact SMS"), call("call-tenant", "Call tenant"), email("email-intro", "Intro email")] },
  { key: "first_contact_sms", category: "intake", label: "First contact SMS", defaultStatus: "Contacting Tenant 1", suggestedActions: [calendar("calendar-book", "Add to calendar"), sms("sms-follow", "Follow-up SMS"), email("email-pm", "PM email")] },
  { key: "first_contact_call", category: "intake", label: "First contact call", defaultStatus: "Contacting Tenant 1", suggestedActions: [calendar("calendar-book", "Add to calendar"), sms("sms-follow", "Follow-up SMS"), call("call-again", "Call again")] },

  { key: "quoting_contact_1", category: "quoting", label: "Quoting contacting 1", defaultStatus: "Quoting (Contacting Tenant)", suggestedActions: [sms("sms-quote", "Quoting SMS"), call("call-tenant", "Call"), calendar("calendar-inspect", "Book inspection")] },
  { key: "quoting_contact_2", category: "quoting", label: "Quoting contacting 2", defaultStatus: "Quoting (Contacting Tenant)", suggestedActions: [sms("sms-quote", "Quoting SMS"), call("call-tenant", "Call"), email("email-pm", "PM email")] },
  { key: "quoting_contact_3", category: "quoting", label: "Quoting contacting 3", defaultStatus: "Quoting (Contacting Tenant)", suggestedActions: [email("email-pm", "Escalate to PM"), call("call-pm", "Call PM"), sms("sms-quote", "Quoting SMS")] },
  { key: "quoting_book_1", category: "quoting", label: "Quoting book 1st", defaultStatus: "Quoting (Scheduled)", suggestedActions: [calendar("calendar-inspect", "Update calendar"), email("email-confirm", "Confirmation email"), sms("sms-confirm", "Confirmation SMS")] },
  { key: "quoting_book_2", category: "quoting", label: "Quoting book 2nd", defaultStatus: "Quoting (Scheduled)", suggestedActions: [calendar("calendar-inspect", "Update calendar"), email("email-confirm", "Confirmation email"), sms("sms-confirm", "Confirmation SMS")] },
  { key: "quoting_book_3", category: "quoting", label: "Quoting book 3rd", defaultStatus: "Quoting (Scheduled)", suggestedActions: [calendar("calendar-inspect", "Update calendar"), email("email-confirm", "Confirmation email"), sms("sms-confirm", "Confirmation SMS")] },
  { key: "quoting_reschedule", category: "quoting", label: "Quoting reschedule", defaultStatus: "Quoting (Scheduled)", suggestedActions: [calendar("calendar-inspect", "Update calendar"), email("email-confirm", "Confirmation email"), sms("sms-confirm", "Confirmation SMS")] },
  { key: "onsite_inspection", category: "quoting", label: "On-site inspection and photos", defaultStatus: "Quoting", suggestedActions: [field("photos", "Photos"), email("email-quote", "Quote email"), sms("sms-quote", "Quote SMS")] },
  { key: "quote_sent", category: "quoting", label: "Quote sent", defaultStatus: "Quoting", suggestedActions: [email("email-quote", "Quote email"), sms("sms-follow", "Follow-up SMS"), calendar("calendar-follow", "Follow-up reminder")] },
  { key: "quote_sent_flourish", category: "quoting", label: "Quote sent (Flourish)", defaultStatus: "Quoting", suggestedActions: [email("email-quote", "Flourish quote email"), sms("sms-follow", "Follow-up SMS")] },
  { key: "quote_sent_fence", category: "quoting", label: "Quote sent (Fence split)", defaultStatus: "Quoting", suggestedActions: [email("email-neighbour", "Neighbour quote email"), email("email-quote", "Quote email"), sms("sms-neighbour", "Neighbour SMS")] },
  { key: "quote_follow_up", category: "quoting", label: "Quote follow-up", defaultStatus: "Quoting", suggestedActions: [sms("sms-follow", "Follow-up SMS"), call("call-tenant", "Call"), email("email-pm", "PM email")] },
  { key: "quote_approved", category: "quoting", label: "Quote approved", defaultStatus: "Quote (Approved)", suggestedActions: [calendar("calendar-book", "Book the work"), sms("sms-book", "Booking SMS"), email("email-confirm", "Confirmation email")] },
  { key: "quote_declined", category: "quoting", label: "Quote declined", defaultStatus: "Cancelled", suggestedActions: [email("email-pm", "PM email"), sms("sms-note", "Note SMS")] },

  { key: "contacting_1", category: "contacting", label: "Contacting 1", defaultStatus: "Contacting Tenant 1", suggestedActions: [sms("sms-book", "Booking SMS"), call("call-tenant", "Call"), calendar("calendar-book", "Add to calendar")] },
  { key: "contacting_2", category: "contacting", label: "Contacting 2", defaultStatus: "Contacting Tenant 2", suggestedActions: [sms("sms-book", "Booking SMS"), call("call-tenant", "Call"), email("email-pm", "PM email")] },
  { key: "contacting_3", category: "contacting", label: "Contacting 3", defaultStatus: "Contacting Tenant 3 Cc PM", suggestedActions: [email("email-pm", "PM email"), call("call-pm", "Call PM"), sms("sms-book", "Booking SMS")] },
  { key: "unreachable_escalate", category: "contacting", label: "Unreachable, escalate to PM or Owner", defaultStatus: "Contacting Tenant 3 Cc PM", suggestedActions: [email("email-pm", "PM email"), email("email-owner", "Owner email"), call("call-pm", "Call PM")] },
  { key: "book_1", category: "contacting", label: "Book 1st time", defaultStatus: "Scheduled", suggestedActions: [calendar("calendar-book", "Update calendar"), email("email-confirm", "Confirmation email"), sms("sms-confirm", "Confirmation SMS")] },
  { key: "book_2", category: "contacting", label: "Book 2nd time", defaultStatus: "Scheduled", suggestedActions: [calendar("calendar-book", "Update calendar"), email("email-confirm", "Confirmation email"), sms("sms-confirm", "Confirmation SMS")] },
  { key: "book_3", category: "contacting", label: "Book 3rd time", defaultStatus: "Scheduled", suggestedActions: [calendar("calendar-book", "Update calendar"), email("email-confirm", "Confirmation email"), sms("sms-confirm", "Confirmation SMS")] },
  { key: "reschedule", category: "contacting", label: "Reschedule", defaultStatus: "Scheduled", suggestedActions: [calendar("calendar-book", "Update calendar"), email("email-confirm", "Confirmation email"), sms("sms-confirm", "Confirmation SMS")] },
  { key: "cancel_visit", category: "contacting", label: "Cancel visit", defaultStatus: "Contacting Tenant 1", suggestedActions: [calendar("calendar-book", "Update calendar"), email("email-confirm", "Cancellation email"), sms("sms-confirm", "Cancellation SMS")] },
  { key: "general_contact_note", category: "contacting", label: "General call or SMS note", defaultStatus: "", suggestedActions: [sms("sms-note", "SMS"), call("call-tenant", "Call"), email("email-pm", "PM email")] },

  { key: "set_key_pickup", category: "vacant", label: "Set key pickup date/time", defaultStatus: "Job Key Appointing", suggestedActions: [calendar("calendar-keys", "Add to calendar"), email("email-pm", "Notify office/PM"), sms("sms-pm", "SMS office/PM")] },
  { key: "notify_office_pm", category: "vacant", label: "Notify office/PM", defaultStatus: "Job Key Appointing", suggestedActions: [email("email-pm", "PM email"), sms("sms-pm", "PM SMS"), calendar("calendar-keys", "Add to calendar")] },
  { key: "add_to_calendar", category: "vacant", label: "Add to calendar", defaultStatus: "Scheduled", suggestedActions: [calendar("calendar-keys", "Update calendar"), email("email-pm", "PM email"), sms("sms-pm", "PM SMS")] },
  { key: "keys_collected", category: "vacant", label: "Keys collected", defaultStatus: "In Progress", suggestedActions: [field("depart", "Depart"), sms("sms-depart", "Depart SMS"), calendar("calendar-visit", "Visit on calendar")] },
  { key: "keys_not_ready", category: "vacant", label: "Keys not ready / reschedule pickup", defaultStatus: "Job Key Appointing", suggestedActions: [calendar("calendar-keys", "Reschedule pickup"), email("email-pm", "PM email"), sms("sms-pm", "PM SMS")] },
  { key: "keys_returned", category: "vacant", label: "Keys returned", defaultStatus: "Mark as Job Finish", suggestedActions: [email("email-complete", "Completion email"), sms("sms-pm", "PM SMS")] },

  { key: "contact_neighbour", category: "neighbour", label: "Contact neighbour", defaultStatus: "", suggestedActions: [sms("sms-neighbour", "Neighbour SMS"), call("call-neighbour", "Call neighbour"), email("email-neighbour", "Neighbour email")] },
  { key: "neighbour_notice", category: "neighbour", label: "Send neighbour notice/access email", defaultStatus: "", suggestedActions: [email("email-neighbour", "Neighbour notice email"), sms("sms-neighbour", "Neighbour SMS")] },
  { key: "awaiting_neighbour", category: "neighbour", label: "Awaiting neighbour approval/split", defaultStatus: "Quoting", suggestedActions: [email("email-neighbour", "Neighbour follow-up"), sms("sms-neighbour", "Neighbour SMS"), call("call-neighbour", "Call neighbour")] },
  { key: "neighbour_complete", category: "neighbour", label: "Neighbour coordination complete", defaultStatus: "", suggestedActions: [calendar("calendar-book", "Book the visit"), sms("sms-confirm", "Confirmation SMS")] },

  { key: "waiting_materials", category: "onsite", label: "Waiting materials/parts", defaultStatus: "In Progress (Waiting)", suggestedActions: [sms("sms-tenant", "Tenant SMS"), email("email-pm", "PM email"), calendar("calendar-book", "Book return")] },
  { key: "depart_sms", category: "onsite", label: "Depart SMS", defaultStatus: "In Progress", suggestedActions: [sms("sms-depart", "Depart SMS"), field("photos", "Photos"), call("call-tenant", "Call")] },
  { key: "no_answer_access", category: "onsite", label: "No answer / no access", defaultStatus: "In Progress (Contacting Tenant)", suggestedActions: [call("call-tenant", "Call"), sms("sms-tenant", "SMS"), email("email-pm", "PM email")] },
  { key: "in_progress_contact", category: "onsite", label: "In Progress contact", defaultStatus: "In Progress (Contacting Tenant)", suggestedActions: [sms("sms-tenant", "SMS"), call("call-tenant", "Call"), email("email-pm", "PM email")] },
  { key: "variation_sent", category: "onsite", label: "Variation sent / awaiting approval", defaultStatus: "Variation 1", suggestedActions: [email("email-pm", "Variation email"), sms("sms-follow", "Follow-up SMS")] },
  { key: "revisit", category: "onsite", label: "Revisit / return visit", defaultStatus: "Return Visit", suggestedActions: [calendar("calendar-book", "Book return"), sms("sms-confirm", "Confirmation SMS"), email("email-confirm", "Confirmation email")] },
  { key: "photos_leave", category: "onsite", label: "Photos and Leave", defaultStatus: "Mark as Job Finish", suggestedActions: [field("leave", "Leave"), email("email-complete", "Completion email"), sms("sms-complete", "Completion SMS")] },

  { key: "completion_email", category: "completion", label: "Completion email", defaultStatus: "Mark as Job Finish", suggestedActions: [email("email-complete", "Completion email"), email("email-pm-review", "PM review email"), field("invoice", "Tax Invoice")] },
  { key: "pm_review_email", category: "completion", label: "PM review email", defaultStatus: "Mark as Job Finish", suggestedActions: [email("email-pm-review", "PM review email"), field("invoice", "Tax Invoice")] },
  { key: "invoice_deposit", category: "completion", label: "Deposit invoice", defaultStatus: "Invoicing (deposit)", suggestedActions: [field("invoice", "Tax Invoice"), email("email-invoice", "Invoice email")] },
  { key: "invoice_stage", category: "completion", label: "Stage invoice", defaultStatus: "Invoicing (Stage 1)", suggestedActions: [field("invoice", "Tax Invoice"), email("email-invoice", "Invoice email")] },
  { key: "invoice_final", category: "completion", label: "Final invoice", defaultStatus: "Invoicing (final)", suggestedActions: [field("invoice", "Tax Invoice"), email("email-invoice", "Invoice email")] },
  { key: "invoice_overdue", category: "completion", label: "Invoice overdue follow-up", defaultStatus: "Overdued", suggestedActions: [email("email-invoice", "Invoice reminder"), sms("sms-follow", "Follow-up SMS"), call("call-pm", "Call PM")] },
  { key: "paid_complete", category: "completion", label: "Paid / Complete", defaultStatus: "Complete", suggestedActions: [email("email-complete", "Completion email"), sms("sms-complete", "Completion SMS")] },

  { key: "after_sales_feedback", category: "aftersales", label: "After-sales feedback received", defaultStatus: "Aftercare", suggestedActions: [sms("sms-tenant", "SMS"), call("call-tenant", "Call"), calendar("calendar-book", "Book after-sales visit")] },
  { key: "book_after_sales", category: "aftersales", label: "Book after-sales visit", defaultStatus: "Aftercare (Contacting Tenant)", suggestedActions: [calendar("calendar-book", "Update calendar"), sms("sms-confirm", "Confirmation SMS"), email("email-confirm", "Confirmation email")] },
  { key: "after_sales_resolved", category: "aftersales", label: "After-sales resolved", defaultStatus: "Complete", suggestedActions: [email("email-complete", "Completion email"), sms("sms-complete", "Completion SMS")] },
];

export const standardMainline = ["confirm_job", "intro_email", "first_contact_sms", "contacting_1", "book_1", "depart_sms", "photos_leave", "completion_email", "invoice_final"] as const;

export const vacantMainline = ["set_key_pickup", "notify_office_pm", "add_to_calendar", "keys_collected", "keys_returned", "completion_email"] as const;

export const neighbourSteps = ["contact_neighbour", "neighbour_notice", "awaiting_neighbour", "neighbour_complete"] as const;

const byKey = new Map(stepLibrary.map((step) => [step.key, step]));

export function stepDefinition(key: string): StepDefinition | null {
  return byKey.get(key) ?? null;
}

export function isStepSource(value: unknown): value is StepSource {
  return typeof value === "string" && (stepSources as readonly string[]).includes(value);
}

export function isVacantJob(job: Pick<StepJobContext, "vacant" | "contactState" | "contactParty">): boolean {
  if (job.vacant) return true;
  if ((job.contactState ?? "").trim() === "vacant_key_pickup") return true;
  return (job.contactParty ?? "").trim().toLowerCase() === "vacant";
}

export function isNeighbourJob(job: Pick<StepJobContext, "neighbour" | "fence">): boolean {
  return job.neighbour === true || job.fence === true;
}

export function jobHasNoEmail(job: Pick<StepJobContext, "hasEmail">): boolean {
  return job.hasEmail === false;
}

export function mainlineFor(job: StepJobContext): readonly string[] {
  return isVacantJob(job) ? vacantMainline : standardMainline;
}

export function boardStepKeys(job: StepJobContext): string[] {
  const keys = [...mainlineFor(job)];
  if (isNeighbourJob(job)) {
    for (const key of neighbourSteps) {
      if (!keys.includes(key)) keys.push(key);
    }
  }
  return keys;
}

function jobHref(job: StepJobContext, path: string): string {
  const jobId = encodeURIComponent(job.jobId);
  const business = encodeURIComponent(job.business);
  return path.replace("{job}", jobId).replace("{business}", business);
}

function actionHref(job: StepJobContext, action: Omit<SuggestedAction, "href" | "muted" | "muteReason">): string {
  if (action.kind === "sms") return jobHref(job, "/jobs/job/{job}/sms?business={business}");
  if (action.kind === "calendar") return jobHref(job, "/jobs/schedule?job={job}&business={business}");
  if (action.kind === "email" && action.id.includes("intro")) return jobHref(job, "/jobs/job/{job}/intro?business={business}");
  if (action.kind === "email" && action.id.includes("quote")) return jobHref(job, "/jobs/job/{job}/quote?business={business}");
  if (action.kind === "email" && action.id.includes("complete")) return `/jobs/leave?job=${encodeURIComponent(job.jobId)}`;
  if (action.kind === "email" && action.id.includes("invoice")) return jobHref(job, "/jobs/job/{job}?business={business}&invoice=1");
  if (action.kind === "email") return jobHref(job, "/jobs/job/{job}?business={business}");
  if (action.kind === "call") return jobHref(job, "/jobs/job/{job}?business={business}");
  if (action.id === "depart") return jobHref(job, "/jobs/depart?job={job}&business={business}");
  if (action.id === "photos") return `/jobs/photos?job=${encodeURIComponent(job.jobId)}`;
  if (action.id === "leave") return `/jobs/leave?job=${encodeURIComponent(job.jobId)}`;
  if (action.id === "invoice") return jobHref(job, "/jobs/job/{job}?business={business}&invoice=1");
  return jobHref(job, "/jobs/job/{job}?business={business}");
}

function decorate(job: StepJobContext, action: Omit<SuggestedAction, "href" | "muted" | "muteReason">): SuggestedAction {
  const noEmail = jobHasNoEmail(job);
  const muted = noEmail && action.kind === "email";
  return {
    ...action,
    href: actionHref(job, action),
    muted,
    muteReason: muted ? "No email (Skip)" : "",
    label: muted ? `${action.label} · No email (Skip)` : action.label,
  };
}

function rankActions(job: StepJobContext, actions: SuggestedAction[]): SuggestedAction[] {
  if (!jobHasNoEmail(job)) return actions;
  const rank = (kind: SuggestedActionKind) => kind === "call" ? 0 : kind === "sms" ? 1 : kind === "calendar" ? 2 : kind === "field" ? 3 : kind === "status" ? 4 : 5;
  return [...actions].sort((left, right) => rank(left.kind) - rank(right.kind));
}

const moreFallback: Omit<SuggestedAction, "href" | "muted" | "muteReason">[] = [
  sms("sms-more", "SMS"),
  call("call-more", "Call"),
  email("email-more-tenant", "Tenant email"),
  email("email-more-owner", "Owner email"),
  email("email-more-neighbour", "Neighbour email"),
  email("email-more-pm", "PM email"),
  calendar("calendar-more", "Calendar"),
];

export function statusChoicesFor(job: StepJobContext, recommended: string): string[] {
  const choices = [recommended, job.status, ...commonStatusLabels].map((value) => value.trim()).filter(Boolean);
  return [...new Set(choices)];
}

/** Next-step checklist: Item #1 is job status, then 3–5 context actions, then + More actions. */
export function suggestNextSteps(stepKey: string, job: StepJobContext): NextStepSuggestion {
  const def = stepDefinition(stepKey) ?? stepLibrary[0]!;
  const decorated = rankActions(job, def.suggestedActions.map((action) => decorate(job, action)));
  const primary = decorated.slice(0, 5);
  const more = rankActions(job, moreFallback.map((action) => decorate(job, action))).filter((action) => !primary.some((item) => item.id === action.id));
  return {
    stepKey: def.key,
    label: def.label,
    defaultStatus: def.defaultStatus || job.status,
    statusChoices: statusChoicesFor(job, def.defaultStatus || job.status),
    actions: primary,
    moreActions: more,
    mainline: isVacantJob(job) ? "vacant" : "standard",
    noEmail: jobHasNoEmail(job),
  };
}

export function smsOutcomeStepKey(outcome: string, job: StepJobContext): string {
  if (isVacantJob(job)) return outcome === "no_answer" ? "keys_not_ready" : "notify_office_pm";
  if (outcome === "no_answer") return /quot/i.test(job.status) ? "quoting_contact_1" : "contacting_1";
  if (outcome === "booked") return /quot/i.test(job.status) ? "quoting_book_1" : "book_1";
  if (/quot/i.test(job.status)) return "quoting_contact_1";
  if (/in progress/i.test(job.status)) return "in_progress_contact";
  if (/after/i.test(job.status)) return "after_sales_feedback";
  return "first_contact_sms";
}

export function callOutcomeStepKey(outcome: string, job: StepJobContext): string {
  if (outcome === "no_answer") return "no_answer_access";
  if (isVacantJob(job)) return "notify_office_pm";
  return "first_contact_call";
}

export function calendarChangeStepKey(action: "book" | "change" | "add" | "cancel" | "move", previousCount: number, quoting: boolean): string {
  if (action === "cancel") return "cancel_visit";
  if (action === "change" || action === "move") return quoting ? "quoting_reschedule" : "reschedule";
  if (quoting) return previousCount >= 2 ? "quoting_book_3" : previousCount === 1 ? "quoting_book_2" : "quoting_book_1";
  return previousCount >= 2 ? "book_3" : previousCount === 1 ? "book_2" : "book_1";
}

export function categoryLabel(category: StepCategory): string {
  if (category === "intake") return "Intake and Intro";
  if (category === "quoting") return "Quoting and Inspection";
  if (category === "contacting") return "Contacting and Booking";
  if (category === "vacant") return "Vacant and Keys";
  if (category === "neighbour") return "Neighbour and Fence";
  if (category === "onsite") return "In Progress and On Site";
  if (category === "completion") return "Completion and Billing";
  return "After-sales and Warranty";
}
