/**
 * Exact Status option names from the Notion Jobs databases, read 22 Nov 2026.
 * Emoro Jobs: ff086255-3e2c-4e2b-a462-fe183e32b1ba
 * Emporo Jobs (Plumbing): 38c91037-f9ca-80fd-a313-d6833c2e589d
 *
 * Neither database has "New", "New Job", "Pick Up Keys", or "Return Keys".
 * Those requests map to the option names below. "Contacting Tenant 3" is
 * stored as "Contacting Tenant 3 Cc PM". Edit the lists to change the dropdown.
 *
 * Closed options such as Complete, Cancelled, Draft, and Mark as Job Finish
 * are left out on purpose. Emoro "Contacting Tenant (Waiting)" is included.
 * The names come from src/lib/job-status/map.ts.
 *
 * Every Status option whose name starts with "In Progress" is included.
 * Re-read from both Jobs databases on 22 Nov 2026:
 * Emoro: In Progress (Collect Key), In Progress, In Progress (Waiting),
 * In Progress (Purchase Material), In Progress (Customer Service),
 * In Progress (Return Key).
 * Emporo: In Progress, In Progress (Purchase Material).
 */

import { smsJobStageOrder as stageOrder, smsStatuses } from "@/lib/job-status/map";

export const smsJobStatuses = {
  emoro: smsStatuses("emoro"),
  emporo: smsStatuses("emporo"),
};

/** Stage order for the dropdown. Earlier stages sort first. */
export const smsJobStageOrder = stageOrder;

/** Show a filter box once the dropdown has more jobs than this. */
export const smsJobSearchAfter = 8;

const allowed = new Set<string>(smsJobStageOrder as readonly string[]);

export function isAllowedSmsStatus(status: string): boolean {
  return allowed.has(status);
}

/** A return visit can be departed while the job is already invoicing. */
export function isDepartSmsStatus(status: string): boolean {
  return isAllowedSmsStatus(status) || status.startsWith("Invoicing") || status === "Return Visit";
}

export function smsJobStage(status: string): number {
  const index = smsJobStageOrder.indexOf(status as (typeof smsJobStageOrder)[number]);
  return index === -1 ? smsJobStageOrder.length : index;
}

const onTheWay = [
  { id: "on-the-way", variant: "1" },
  { id: "on-the-way", variant: "2" },
  { id: "on-the-way", variant: "3" },
  { id: "on-the-way", variant: "4" },
  { id: "on-the-way", variant: "5" },
  { id: "on-the-way", variant: "6" },
  { id: "on-the-way", variant: "7" },
  { id: "on-the-way", variant: "9" },
  { id: "on-the-way", variant: "8" },
  { id: "confirm", variant: "" },
  { id: "reschedule", variant: "" },
] as const;

/** At the door, no answer, and can't make it today. */
const visitExtras = [
  { id: "on-the-way", variant: "6" },
  { id: "on-the-way", variant: "7" },
  { id: "on-the-way", variant: "9" },
] as const;

const quoteInspection = { id: "on-the-way", variant: "8" } as const;

const firstVisit = [
  { id: "first-visit", variant: "" },
  { id: "follow-up", variant: "" },
] as const;

/** Reached, but the time is not locked yet. */
const confirmingTime = [
  { id: "follow-up", variant: "" },
  { id: "confirm", variant: "" },
] as const;

/** A time is locked. Reminder first, then the door and reschedule texts. */
const scheduledReminder = [
  { id: "confirm", variant: "" },
  { id: "arrival", variant: "today" },
  { id: "arrival", variant: "enroute" },
  { id: "reschedule", variant: "" },
  ...visitExtras,
] as const;

const keysCollect = [{ id: "keys", variant: "collect" }] as const;

/** Statuses with no SMS button. "Invoicing…" is matched separately. */
const silentStatuses = new Set([
  "Draft",
  "Mark as Job Finish",
  "Complete",
  "Refund",
  "Overdued",
  "Cancelled",
  "Combined",
  "Bad Debt",
]);

export function smsStatusHasMessage(status: string): boolean {
  const text = status.trim();
  if (/^invoicing\b/i.test(text)) return false;
  return !silentStatuses.has(text);
}

/** Template ids for each exact status. Unknown labels fall back in suggestTemplates. */
export const smsStageSuggestions: Record<string, Array<{ id: string; variant: string }>> = {
  "New Work Order": [...firstVisit],
  "Contacting Tenant 0": [...firstVisit],
  "Contacting Tenant 1": [
    { id: "follow-up", variant: "" },
    { id: "first-visit", variant: "" },
  ],
  "Contacting Tenant 2": [
    { id: "follow-up", variant: "" },
    { id: "cant-reach", variant: "" },
  ],
  "Contacting Tenant 3 Cc PM": [
    { id: "cant-reach", variant: "" },
    { id: "follow-up", variant: "" },
  ],
  "Contacting Tenant (Waiting)": [
    { id: "follow-up", variant: "" },
    { id: "confirm", variant: "" },
  ],
  "Quoting (Collect Key)": [...keysCollect],
  "Quoting (Contacting Tenant)": [quoteInspection, ...firstVisit],
  Quoting: [...firstVisit],
  "Quote (Approved)": [
    { id: "confirm", variant: "" },
    { id: "arrival", variant: "today" },
    { id: "reschedule", variant: "" },
  ],
  "Time Confirming": [...confirmingTime],
  Scheduled: [...scheduledReminder, quoteInspection],
  "Quoting (Time Confirming)": [quoteInspection, ...confirmingTime],
  "Quoting (Scheduled)": [quoteInspection, ...scheduledReminder],
  "In Progress (Contacting Tenant)": [...firstVisit],
  "In Progress (Time Confirming)": [...confirmingTime],
  "In Progress (Scheduled)": [...onTheWay],
  "Job Key Appointing": [...keysCollect],
  "In Progress (Collect Key)": [...keysCollect],
  "In Progress": [...onTheWay],
  "In Progress (Waiting)": [
    { id: "follow-up", variant: "" },
    { id: "confirm", variant: "" },
  ],
  "In Progress (Purchase Material)": [
    { id: "return-finish", variant: "" },
    { id: "confirm", variant: "" },
    { id: "reschedule", variant: "" },
  ],
  "In Progress (Customer Service)": [
    { id: "follow-up", variant: "" },
    { id: "confirm", variant: "" },
  ],
  "In Progress (Return Key)": [{ id: "keys", variant: "return" }],
  "Return Visit": [
    { id: "return-finish", variant: "" },
    { id: "confirm", variant: "" },
    { id: "reschedule", variant: "" },
  ],
  "Awaiting Approval": [{ id: "awaiting-approval", variant: "" }],
  "Variation 1": [
    { id: "variation", variant: "" },
    { id: "variation-tenant", variant: "" },
  ],
  "Variation 2": [
    { id: "variation", variant: "" },
    { id: "variation-tenant", variant: "" },
  ],
  Aftercare: [{ id: "aftercare", variant: "" }],
  "Aftercare (Contacting Tenant)": [...firstVisit],
  "Aftercare (Time Confirming)": [...confirmingTime],
  "Aftercare (Scheduled)": [...scheduledReminder],
};

/** A test job title or address starts with TEST, in any case, after trimming. */
export function isSmsTestJob(value: string): boolean {
  return value.trim().toLowerCase().startsWith("test");
}

/**
 * Production hides TEST jobs. Preview, local development, and the test runner
 * keep them, the same split as a TEST invoice that is marked isTest and still shown while testing.
 */
export function smsIncludeTestJobs(env: { VERCEL_ENV?: string } = { VERCEL_ENV: process.env.VERCEL_ENV }): boolean {
  return env.VERCEL_ENV !== "production";
}
