import { compareIntro, compareInvoice, compareLeave, compareSchedule } from "@/lib/platform/automations/compare";
import { runShadow, type IntroShadow, type InvoiceShadow, type LeaveShadow, type ScheduleShadow } from "@/lib/platform/automations/flows";
import type { CompareRow, FlowResult } from "@/lib/platform/automations/types";

export const testEmail = "test@orosvc.com";
export const testPhone = "0430016655";
export const sampleAsOf = "2026-11-30";

export const sampleInvoices: InvoiceShadow[] = [
  { id: "inv-due", business: "emoro", invoiceNumber: "EMB_I_TEST", status: "Sent (Final Tax Invoice)", issueDate: "2026-09-01", address: "1 Test Street", pmEmail: testEmail, reminderSent: false },
  { id: "inv-sent", business: "emporo", invoiceNumber: "EMP_I_TEST", status: "Sent (Final Tax Invoice)", issueDate: "2026-09-01", address: "2 Test Street", pmEmail: testEmail, reminderSent: true },
  { id: "inv-draft", business: "emoro", invoiceNumber: "EMB_I_DRAFT", status: "Draft", issueDate: "2026-09-01", address: "3 Test Street", pmEmail: testEmail, reminderSent: false },
];

export const sampleIntros: IntroShadow[] = [
  { id: "job-queued", business: "emoro", address: "1 Test Street", brand: "Emoro Building", status: "queued", description: "Leaking tap", tenantEmail: testEmail, tenantName: "Test Tenant" },
  { id: "job-sent", business: "emporo", address: "2 Test Street", brand: "Emporo Plumbing", status: "sent", description: "Blocked drain", tenantEmail: testEmail, tenantName: "Test Tenant" },
];

export const sampleLeaves: LeaveShadow[] = [
  { id: "job-complete", business: "emoro", address: "1 Test Street", outcome: "complete", rework: false, observedStatus: "Mark as Job Finish" },
  { id: "job-return", business: "emporo", address: "2 Test Street", outcome: "return", rework: false, observedStatus: "In Progress" },
];

export const sampleSchedules: ScheduleShadow[] = [
  {
    id: "job-booked",
    business: "emoro",
    address: "1 Test Street",
    scheduledStart: "2026-12-01T09:00:00.000+11:00",
    scheduledEnd: "",
    contactName: "Test Tenant",
    contactPhone: testPhone,
    tenants: [{ name: "Test Tenant", phone: testPhone }],
    jobDescription: "Leaking tap",
    priority: "High",
    recipient: testEmail,
    calendarEventId: "event-1",
    emailThreadId: "",
    scheduleEmailSent: true,
  },
];

export function sampleReport(asOf = sampleAsOf): { results: FlowResult[]; compare: CompareRow[] } {
  const results = runShadow({ asOf, invoices: sampleInvoices, intros: sampleIntros, leaves: sampleLeaves, schedules: sampleSchedules });
  const compare = [
    ...sampleInvoices.map((row) => compareInvoice(row, asOf)),
    compareIntro(sampleIntros[0]!, "queued"),
    compareIntro(sampleIntros[1]!, "sent"),
    ...sampleLeaves.map((row) => compareLeave(row)),
    ...sampleSchedules.map((row) => compareSchedule(row)),
  ];
  return { results, compare };
}
