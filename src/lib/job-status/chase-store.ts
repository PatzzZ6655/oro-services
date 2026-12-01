import "server-only";
import { neon } from "@neondatabase/serverless";
import { databaseConnectionString } from "@/lib/jobs/connection";
import type { Query } from "@/lib/jobs/queries";
import { assertShadowBranch, platformDatabaseDecision } from "@/lib/platform/automations/types";
import { confirmBooking, insertChase, nextStepView, type ChaseContact, type ChaseStep } from "@/lib/job-status/chase";

export async function openChaseQuery(): Promise<{ query: Query; branch: string } | { note: string }> {
  const url = process.env.PLATFORM_DATABASE_URL?.trim() ?? "";
  const decision = platformDatabaseDecision(url);
  if (decision === "missing") return { note: "The test database is not connected." };
  if (decision === "refused") return { note: "Refusing the production database." };
  const sql = neon(databaseConnectionString(url));
  const query: Query = async (text, params = []) => (await sql.query(text, params)) as never[];
  const found = await query<{ branch: string | null }>(`SELECT current_setting('neon.branch_id', true) AS branch`);
  const branch = found[0]?.branch ?? "";
  assertShadowBranch(branch);
  return { query, branch };
}

export async function saveChase(query: Query, input: {
  jobId: string;
  step: 1 | 2;
  status: string;
  phone: string;
  tenantName: string;
  address: string;
  brand: string;
}): Promise<{ id: string; nextStatus: string; sends: false }> {
  const row = insertChase(input);
  await query(row.text, row.params);
  return { id: row.id, nextStatus: row.nextStatus, sends: false };
}

export async function loadChase(query: Query, id: string): Promise<ChaseContact | null> {
  const rows = await query<{
    job_id: string;
    step: number;
    status_snapshot: string | null;
    phone: string | null;
    tenant_name: string | null;
    address: string | null;
    brand: string | null;
    pm_email: string | null;
    thread_id: string | null;
    subject: string | null;
  }>(
    `SELECT job_id, step, status_snapshot, phone, tenant_name, address, brand, pm_email, thread_id, subject
     FROM platform.tenant_chases WHERE id = $1 AND stopped_at IS NULL`,
    [id],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    jobId: row.job_id,
    step: row.step,
    statusSnapshot: row.status_snapshot ?? "",
    phone: row.phone ?? "",
    tenantName: row.tenant_name ?? "",
    address: row.address ?? "",
    brand: row.brand ?? "",
    pmEmail: row.pm_email ?? "",
    threadId: row.thread_id ?? "",
    subject: row.subject ?? "",
  };
}

/** Records the booked time on the chase row. Notion and Google Calendar are not written. */
export async function storeBooking(query: Query, chaseId: string, start: string, address: string): Promise<ReturnType<typeof confirmBooking>> {
  const booked = confirmBooking({ address, start });
  await query(
    `UPDATE platform.tenant_chases
     SET stopped_at = now(), booked_start = $2, intended_status = $3
     WHERE id = $1 AND stopped_at IS NULL`,
    [chaseId, start, booked.status],
  );
  return booked;
}

export async function storeNextStep(query: Query, chase: ChaseContact, chaseId: string): Promise<{ nextStatus: string; sends: false }> {
  const view = nextStepView(chase);
  if (view.kind === "sms") {
    const row = insertChase({
      jobId: chase.jobId,
      step: 2,
      status: chase.statusSnapshot,
      phone: chase.phone,
      tenantName: chase.tenantName,
      address: chase.address,
      brand: chase.brand,
      pmEmail: chase.pmEmail,
      threadId: chase.threadId,
      subject: chase.subject,
    });
    await query(row.text, row.params);
    await query(`UPDATE platform.tenant_chases SET stopped_at = now() WHERE id = $1`, [chaseId]);
    return { nextStatus: view.nextStatus, sends: false };
  }
  await query(
    `UPDATE platform.tenant_chases SET stopped_at = now(), intended_status = $2, step = 3, next_status = $2 WHERE id = $1`,
    [chaseId, view.nextStatus],
  );
  return { nextStatus: view.nextStatus, sends: false as const };
}

export function chaseStep(value: number): ChaseStep {
  if (value === 2) return 2;
  if (value === 3) return 3;
  return 1;
}
