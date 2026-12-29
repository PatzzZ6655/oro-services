import type { Query } from "@/lib/jobs/queries";
import type { GmailReconcileClient } from "@/lib/platform/outbox/gmail-reconcile";
import type { ProductionSendTransport } from "@/lib/platform/gmail-production/production-send";
import type { ProductionFetch } from "@/lib/platform/gmail-production/oauth";

export type GmailRouteTestHooks = {
  query?: Query;
  transport?: ProductionSendTransport;
  gmail?: GmailReconcileClient;
  fetchImpl?: ProductionFetch;
  reconcileBudgetMs?: number;
  now?: Date;
  confirmSend?: boolean;
};

let hooks: GmailRouteTestHooks | null = null;

function localTestDatabase(): boolean {
  const url = process.env.PLATFORM_DATABASE_URL?.trim() ?? "";
  try {
    const host = new URL(url).hostname.trim().toLowerCase();
    return host === "localhost" || host === "127.0.0.1";
  } catch {
    return false;
  }
}

/** Test-only seam. Ignored unless the explicit flag is set against local PostgreSQL. */
export function readGmailRouteTestHooks(): GmailRouteTestHooks | null {
  if (process.env.STAGE2CD_ROUTE_TEST_HOOKS !== "1" || !localTestDatabase()) return null;
  return hooks;
}

export function setGmailRouteTestHooks(next: GmailRouteTestHooks | null): void {
  if (process.env.STAGE2CD_ROUTE_TEST_HOOKS !== "1" || !localTestDatabase()) {
    hooks = null;
    return;
  }
  hooks = next;
}
