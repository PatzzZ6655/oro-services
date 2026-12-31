import { OPTIONAL_ITEMS, REQUIRED_ITEMS } from "@/lib/jobs-app/checklist";
import { isBusiness, type Business } from "@/lib/jobs-app/types";
import { sameJobId, plainJobId } from "@/lib/jobs-app/visit";

export const leaveDraftKey = "oro.jobs.leave.draft";

const known = new Set<string>([...REQUIRED_ITEMS, ...OPTIONAL_ITEMS]);
const noteLimit = 4000;

export type LeaveDraft = {
  jobId: string;
  business?: Business;
  step: "checklist" | "outcome" | "details";
  checked: string[];
  outcome: "return" | "complete" | "";
  notes: string;
  issues: string;
  photoCount: number;
  includeVoucher: boolean;
  includeReview: boolean;
};

function clip(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

export function leaveDraftDirty(draft: LeaveDraft): boolean {
  if (draft.step !== "checklist" || draft.outcome || draft.notes || draft.issues || draft.photoCount > 0) return true;
  return draft.checked.length > 0;
}

export function parseLeaveDraft(raw: string | null): LeaveDraft | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    if (!value || typeof value !== "object") return null;
    const jobId = clip(value.jobId, 120);
    if (!jobId) return null;
    const checked = Array.isArray(value.checked)
      ? value.checked.filter((item): item is string => typeof item === "string" && known.has(item)).slice(0, known.size)
      : [];
    const count = typeof value.photoCount === "number" ? value.photoCount : Number(value.photoCount);
    const draft: LeaveDraft = {
      jobId,
      ...(isBusiness(value.business) ? { business: value.business } : {}),
      step: value.step === "outcome" || value.step === "details" ? value.step : "checklist",
      checked,
      outcome: value.outcome === "return" || value.outcome === "complete" ? value.outcome : "",
      notes: typeof value.notes === "string" ? value.notes.slice(0, noteLimit) : "",
      issues: typeof value.issues === "string" ? value.issues.slice(0, noteLimit) : "",
      photoCount: Number.isFinite(count) ? Math.max(0, Math.min(20, Math.floor(count))) : 0,
      includeVoucher: value.includeVoucher === true || value.includeVoucher === "1",
      includeReview: value.includeReview === true || value.includeReview === "1",
    };
    return leaveDraftDirty(draft) ? draft : null;
  } catch {
    return null;
  }
}

function store(): Storage | null {
  try {
    if (typeof sessionStorage === "undefined") return null;
    return sessionStorage;
  } catch {
    return null;
  }
}

export type LeaveDraftScope = { jobId: string; business: Business };

export function leaveDraftScopeKey(scope: LeaveDraftScope): string {
  return `${leaveDraftKey}:${scope.business}:${plainJobId(scope.jobId)}`;
}

function draftMatches(draft: LeaveDraft | null, scope: LeaveDraftScope, legacyVisit?: LeaveDraftScope | null): draft is LeaveDraft {
  if (!draft || !sameJobId(draft.jobId, scope.jobId)) return false;
  if (draft.business) return draft.business === scope.business;
  // Older unbranded drafts may only be restored if the pre-existing local
  // departure independently identifies this exact job and brand.
  return Boolean(legacyVisit && legacyVisit.business === scope.business && sameJobId(legacyVisit.jobId, scope.jobId));
}

/** Scoped drafts coexist when switching jobs; never borrow another job's text. */
export function readLeaveSnapshot(scope?: LeaveDraftScope, legacyVisit?: LeaveDraftScope | null): string {
  try {
    const memory = store();
    if (!memory) return "\0";
    if (!scope) return memory.getItem(leaveDraftKey) || "\0";
    const scoped = memory.getItem(leaveDraftScopeKey(scope));
    if (scoped) {
      const draft = parseLeaveDraft(scoped);
      return draftMatches(draft, scope) ? scoped : "\0";
    }
    const legacy = parseLeaveDraft(memory.getItem(leaveDraftKey));
    if (!draftMatches(legacy, scope, legacyVisit)) return "\0";
    const migrated = JSON.stringify({ ...legacy, business: scope.business });
    // Only remove the legacy record after successfully transferring it.
    try {
      memory.setItem(leaveDraftScopeKey(scope), migrated);
      memory.removeItem(leaveDraftKey);
    } catch { /* keep the original; this in-memory restoration still works */ }
    return migrated;
  } catch {
    return "\0";
  }
}

export function writeStoredLeaveDraft(draft: LeaveDraft): void {
  const memory = store();
  if (!memory || !draft.jobId.trim()) return;
  try {
    const key = draft.business ? leaveDraftScopeKey({ jobId: draft.jobId, business: draft.business }) : leaveDraftKey;
    if (!leaveDraftDirty(draft)) {
      const existing = parseLeaveDraft(memory.getItem(key));
      if (existing && sameJobId(existing.jobId, draft.jobId) && (!draft.business || existing.business === draft.business)) memory.removeItem(key);
      return;
    }
    memory.setItem(key, JSON.stringify(draft));
  } catch {
    // A full or blocked store must not stop the checklist.
  }
}

export const invoiceHandoffKey = "oro.jobs.invoice.handoff";

export type InvoiceHandoff = { jobId: string; business: Business; notes: string; issues: string; outcome: string };

function invoiceHandoffScopeKey(scope: LeaveDraftScope): string { return `${invoiceHandoffKey}:${scope.business}:${plainJobId(scope.jobId)}`; }

export function writeInvoiceHandoff(value: InvoiceHandoff): void {
  const memory = store();
  if (!memory || !value.jobId.trim() || !isBusiness(value.business)) return;
  try {
    memory.setItem(invoiceHandoffScopeKey(value), JSON.stringify({
      jobId: value.jobId.trim(),
      business: value.business,
      notes: clip(value.notes, noteLimit),
      issues: clip(value.issues, noteLimit),
      outcome: value.outcome === "complete" || value.outcome === "return" ? value.outcome : "",
    }));
  } catch {
    // A blocked store must not stop Leave.
  }
}

export function readInvoiceHandoff(jobId: string, business: Business): InvoiceHandoff | null {
  try {
    const raw = store()?.getItem(invoiceHandoffScopeKey({ jobId, business }));
    if (!raw) return null;
    const value = JSON.parse(raw) as Record<string, unknown>;
    const stored = clip(value.jobId, 120);
    if (!stored || !sameJobId(stored,jobId) || value.business !== business) return null;
    return {
      jobId: stored,
      business,
      notes: clip(value.notes, noteLimit),
      issues: clip(value.issues, noteLimit),
      outcome: value.outcome === "complete" || value.outcome === "return" ? value.outcome : "",
    };
  } catch {
    return null;
  }
}

export function clearStoredLeaveDraft(scope?: LeaveDraftScope | null, legacyVisit?: LeaveDraftScope | null): void {
  try {
    const memory = store();
    if (!memory) return;
    if (!scope) return; // no verified target: leave drafts untouched
    memory.removeItem(leaveDraftScopeKey(scope));
    if (draftMatches(parseLeaveDraft(memory.getItem(leaveDraftKey)),scope,legacyVisit)) memory.removeItem(leaveDraftKey);
  } catch {
    // Ignore a blocked store.
  }
}
