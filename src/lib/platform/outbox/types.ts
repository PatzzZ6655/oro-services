import type { Business } from "@/lib/jobs-app/types";

/** Future SaaS account key. Named org_id so it is not confused with a rental tenant. */
export const DEFAULT_ORG_ID = "oro";

/** Standard outbound mail waits 10 minutes so the sender can undo. Not 3 minutes. */
export const UNDO_SEND_WINDOW_MS = 10 * 60 * 1000;

export const emailOutboxStatuses = ["queued", "canceled", "sending", "sent", "unknown", "failed", "mock_delivered"] as const;
export type EmailOutboxStatus = (typeof emailOutboxStatuses)[number];

export const immediateEmailChannels = ["immediate", "otp", "urgent"] as const;
export type ImmediateEmailChannel = (typeof immediateEmailChannels)[number];

export const EMAIL_OUTBOX_REF_HEADER = "X-ORO-Outbox-Ref";

export type EmailOutboxRow = {
  id: string;
  orgId: string;
  business: Business;
  jobId: string | null;
  invoiceId: string | null;
  channel: string;
  idempotencyKey: string;
  status: EmailOutboxStatus;
  scheduledSendAt: string;
  canceledAt: string | null;
  claimedAt: string | null;
  claimToken: string | null;
  sentAt: string | null;
  smtpMessageId: string;
  reconciliationRef: string;
  logicalSendKey: string;
  providerMessageId: string;
  deliveredRfcMessageId: string;
  transport: string;
  revisionKey: string;
  attemptCount: number;
  lastError: string;
  payload: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type EmailOutboxEnqueueInput = {
  orgId?: string;
  business: Business;
  jobId?: string | null;
  invoiceId?: string | null;
  channel: string;
  idempotencyKey: string;
  payload?: Record<string, unknown>;
  /** Explicit bypass of the 10-minute hold. OTP / urgent / immediate channels also bypass. */
  immediate?: boolean;
  reconciliationRef?: string;
  logicalSendKey?: string;
  transport?: string;
  revisionKey?: string;
};

export type EmailOutboxConflict = {
  ok: false;
  conflict: true;
  status: EmailOutboxStatus | "missing";
  reason: string;
};

export type EmailOutboxSuccess<T extends EmailOutboxRow = EmailOutboxRow> = {
  ok: true;
  conflict: false;
  row: T;
  idempotent?: boolean;
};
