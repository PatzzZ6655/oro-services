import { productionBranchId, assertShadowBranch } from "@/lib/platform/automations/types";
import { isTestJob } from "@/lib/platform/test-job";
import type { BillingJob } from "@/lib/platform/billing/types";

/** Off unless the env is exactly 1. */
export function billingShadowEnabled(env: object = process.env): boolean {
  return (env as { PLATFORM_BILLING_SHADOW?: string }).PLATFORM_BILLING_SHADOW === "1";
}

/** A title or address that starts with TEST, the test mobile, or the create result's test mark. */
export function isBillingTestJob(job: BillingJob): boolean {
  const title = (job.title ?? "").trim();
  const address = (job.address ?? "").trim();
  if (/^TEST\b/i.test(title) || /^TEST\b/i.test(address)) return true;
  if (isTestJob(job.phone)) return true;
  return job.isTest === true;
}

export function isShadowEligible(input: { job: BillingJob; env: object; branchId: string }): { ok: true } | { ok: false; reason: string } {
  if (!billingShadowEnabled(input.env)) return { ok: false, reason: "off" };
  if (!isBillingTestJob(input.job)) return { ok: false, reason: "not a test job" };
  if (!input.branchId || input.branchId === productionBranchId || input.branchId.includes(productionBranchId)) {
    return { ok: false, reason: "refused" };
  }
  try {
    assertShadowBranch(input.branchId);
  } catch {
    return { ok: false, reason: "refused" };
  }
  return { ok: true };
}
