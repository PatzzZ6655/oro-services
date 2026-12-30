import {contactingTenantStatusOrder} from "./map";
/** Shared presentation helpers: this module must not import server or DB code. */
export const testChasePhone = "0430016655";
export type ChaseStep = 1 | 2 | 3;
export function chaseSmsKind(templateId: string): ChaseStep | null {
  if (templateId === "first-visit") return 1;
  if (templateId === "follow-up") return 2;
  return null;
}

export function melbourneHour(now = new Date()): number {
  return Number(new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Melbourne", hour: "numeric", hourCycle: "h23" }).format(now));
}

/** Normal reminders only run from 08:00 through 20:59 Melbourne. */
export function chaseWindow(now = new Date()): boolean {
  const hour = melbourneHour(now);
  return hour >= 8 && hour < 21;
}


const stageChaseStatuses = ["Quoting (Contacting Tenant)", "In Progress (Contacting Tenant)", "Aftercare (Contacting Tenant)"];

/**
 * Direct jobs move Contacting Tenant 1, then 2, then 3 Cc PM.
 * Contacting Tenant 0 is only "created, not contacted".
 * A quote, in-progress, or aftercare contacting label stays put while the step number advances.
 */
export function chaseNextStatus(step: ChaseStep, current = ""): string {
  if (stageChaseStatuses.includes(current.trim())) return current.trim();
  if (step === 1) return contactingTenantStatusOrder[1];
  if (step === 2) return contactingTenantStatusOrder[2];
  return contactingTenantStatusOrder[3];
}
