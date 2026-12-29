import type { Query } from "@/lib/jobs/queries";
import { DEFAULT_ORG_ID } from "@/lib/platform/outbox/types";

/** Documented Stage 2C+D lock order. Never acquire these in another sequence. */
export const STAGE2_LOCK_ORDER = "advisory lock → session row → gates in fixed business order → outbox/barrier";
export const STAGE2_ADVISORY_LOCK = "stage2-online-auto-lockback-watchdog";
export const STAGE2_GATE_BUSINESS_ORDER = ["emoro", "emporo"] as const;

export async function acquireStage2AdvisoryLock(tx: Query): Promise<void> {
  await tx(`SELECT pg_advisory_xact_lock(hashtext($1))`, [STAGE2_ADVISORY_LOCK]);
}

export async function lockControlledSessionRow(tx: Query, sessionId: string): Promise<void> {
  await tx(
    `SELECT session_id FROM platform.invoice_gmail_controlled_session WHERE session_id = $1::uuid FOR UPDATE`,
    [sessionId],
  );
}

export async function lockLegacyGatesInBusinessOrder(tx: Query, orgId = DEFAULT_ORG_ID): Promise<void> {
  await tx(
    `SELECT org_id, business, send_enabled, revoked
       FROM platform.invoice_gmail_send_gate
      WHERE org_id = $1 AND business IN ('emoro', 'emporo')
      ORDER BY business
      FOR UPDATE`,
    [orgId],
  );
}

export async function lockSessionGatesInBusinessOrder(tx: Query, sessionId: string): Promise<void> {
  await tx(
    `SELECT business FROM platform.invoice_gmail_session_gate
      WHERE session_id = $1::uuid
      ORDER BY business
      FOR UPDATE`,
    [sessionId],
  );
}
