import { skipLabel, stepDefinition, type StepOutcome, type StepSource } from "@/lib/jobs-app/step-library";

export type ChecklistItemStatus = "pending" | "done" | "skipped";

export type StepChecklistJson = {
  jobStatus?: { recommended?: string; chosen?: string; skipped?: boolean; applied?: boolean };
  items?: Record<string, ChecklistItemStatus>;
};

export type StepLogEntry = {
  id: string;
  jobId: string;
  business: string;
  stepKey: string;
  outcome: StepOutcome | string;
  contactId: string;
  contactLabel: string;
  recordedAt: string;
  appointmentAt: string;
  source: StepSource | string;
  note: string;
  checklist: StepChecklistJson;
  deletedAt: string;
};

export type StepBoardRow = {
  stepKey: string;
  label: string;
  latest: StepLogEntry | null;
  history: StepLogEntry[];
  count: number;
  inferred: boolean;
  skipped: boolean;
  done: boolean;
};

export type InferredStepFacts = {
  introStatus?: string;
  introAt?: string;
  introSkippedAt?: string;
  firstBookingAt?: string;
  smsSkippedAt?: string;
  scheduled?: string;
  bookSkippedAt?: string;
  departedAt?: string;
  visitDepartedAt?: string;
  departSkippedAt?: string;
  completedAt?: string;
  completionEmailed?: boolean;
  keyPickupDate?: string;
  keysCollectedAt?: string;
  keysReturned?: boolean;
  keysReturnedAt?: string;
  quoteSent?: boolean;
};

function stamp(value: string | undefined): string {
  return (value ?? "").trim();
}

function inferredEntry(jobId: string, business: string, stepKey: string, recordedAt: string, outcome: string): StepLogEntry {
  return {
    id: `inferred:${stepKey}`,
    jobId,
    business,
    stepKey,
    outcome,
    contactId: "",
    contactLabel: "",
    recordedAt,
    appointmentAt: "",
    source: "manual",
    note: "",
    checklist: {},
    deletedAt: "",
  };
}

/** Existing job columns still tick the board. No backfill is required. */
export function inferredStepEntries(jobId: string, business: string, facts: InferredStepFacts): StepLogEntry[] {
  const rows: StepLogEntry[] = [];
  const intro = stamp(facts.introStatus).toLowerCase().replace(/\s+/g, "");
  if (intro === "sent" || intro === "queued" || intro === "alreadysent") rows.push(inferredEntry(jobId, business, "intro_email", stamp(facts.introAt), "done"));
  else if (intro === "skipped" || stamp(facts.introSkippedAt)) rows.push(inferredEntry(jobId, business, "intro_email", stamp(facts.introSkippedAt) || stamp(facts.introAt), "skipped"));
  if (stamp(facts.firstBookingAt)) rows.push(inferredEntry(jobId, business, "first_contact_sms", stamp(facts.firstBookingAt), "sent"));
  else if (stamp(facts.smsSkippedAt)) rows.push(inferredEntry(jobId, business, "first_contact_sms", stamp(facts.smsSkippedAt), "skipped"));
  if (stamp(facts.scheduled)) rows.push(inferredEntry(jobId, business, "book_1", stamp(facts.scheduled), "booked"));
  else if (stamp(facts.bookSkippedAt)) rows.push(inferredEntry(jobId, business, "book_1", stamp(facts.bookSkippedAt), "skipped"));
  if (stamp(facts.keyPickupDate)) rows.push(inferredEntry(jobId, business, "set_key_pickup", stamp(facts.keyPickupDate), "done"));
  if (stamp(facts.keysCollectedAt)) rows.push(inferredEntry(jobId, business, "keys_collected", stamp(facts.keysCollectedAt), "done"));
  if (facts.keysReturned) rows.push(inferredEntry(jobId, business, "keys_returned", stamp(facts.keysReturnedAt), "done"));
  if (stamp(facts.visitDepartedAt) || stamp(facts.departedAt)) rows.push(inferredEntry(jobId, business, "depart_sms", stamp(facts.visitDepartedAt) || stamp(facts.departedAt), "done"));
  else if (stamp(facts.departSkippedAt)) rows.push(inferredEntry(jobId, business, "depart_sms", stamp(facts.departSkippedAt), "skipped"));
  if (stamp(facts.completedAt)) rows.push(inferredEntry(jobId, business, "photos_leave", stamp(facts.completedAt), "done"));
  if (facts.completionEmailed) rows.push(inferredEntry(jobId, business, "completion_email", stamp(facts.completedAt), "done"));
  if (facts.quoteSent) rows.push(inferredEntry(jobId, business, "quote_sent", "", "sent"));
  return rows;
}

export function liveStepLogs(entries: readonly StepLogEntry[]): StepLogEntry[] {
  return entries.filter((entry) => !entry.deletedAt.trim()).sort((left, right) => right.recordedAt.localeCompare(left.recordedAt));
}

export function boardRows(input: {
  jobId: string;
  business: string;
  stepKeys: readonly string[];
  logs: readonly StepLogEntry[];
  inferred?: InferredStepFacts;
}): StepBoardRow[] {
  const live = liveStepLogs([...input.logs, ...inferredStepEntries(input.jobId, input.business, input.inferred ?? {})]);
  return input.stepKeys.map((stepKey) => {
    const history = live.filter((entry) => entry.stepKey === stepKey);
    const latest = history[0] ?? null;
    const skipped = latest?.outcome === "skipped";
    return {
      stepKey,
      label: stepDefinition(stepKey)?.label ?? stepKey,
      latest,
      history,
      count: history.length,
      inferred: Boolean(latest?.id.startsWith("inferred:")),
      skipped,
      done: Boolean(latest) && !skipped,
    };
  });
}

export function emptyChecklist(recommended: string): StepChecklistJson {
  return { jobStatus: { recommended, chosen: "", skipped: false, applied: false }, items: {} };
}

export function markChecklistItem(checklist: StepChecklistJson, itemId: string, status: ChecklistItemStatus): StepChecklistJson {
  return { ...checklist, items: { ...(checklist.items ?? {}), [itemId]: status } };
}

export function skipChecklistLabel(): string {
  return skipLabel;
}

export type MemoryStepLog = {
  list: (jobId: string) => StepLogEntry[];
  append: (entry: Omit<StepLogEntry, "id" | "deletedAt"> & { id?: string }) => StepLogEntry;
  updateChecklist: (id: string, checklist: StepChecklistJson) => StepLogEntry | null;
  undo: (id: string, at?: string) => StepLogEntry | null;
};

/** Append-only memory store used by unit tests. Undo is a soft delete. */
export function createMemoryStepLog(seed: readonly StepLogEntry[] = []): MemoryStepLog {
  const rows = seed.map((entry) => ({ ...entry, checklist: { ...entry.checklist } }));
  return {
    list(jobId) {
      return liveStepLogs(rows.filter((entry) => entry.jobId.replace(/-/g, "") === jobId.replace(/-/g, "")));
    },
    append(entry) {
      const saved: StepLogEntry = {
        ...entry,
        id: entry.id || `log-${rows.length + 1}`,
        deletedAt: "",
        checklist: entry.checklist ?? {},
      };
      rows.push(saved);
      return saved;
    },
    updateChecklist(id, checklist) {
      const found = rows.find((entry) => entry.id === id && !entry.deletedAt);
      if (!found) return null;
      found.checklist = checklist;
      return found;
    },
    undo(id, at = new Date().toISOString()) {
      const found = rows.find((entry) => entry.id === id && !entry.deletedAt);
      if (!found) return null;
      found.deletedAt = at;
      return found;
    },
  };
}
