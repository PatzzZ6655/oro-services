import { after } from "next/server.js";
import { logBillingShadow } from "@/lib/platform/billing/log";

/** Runs only after the response is built. A failure does not change that response. */
export function scheduleBillingTee(task: () => Promise<void>): void {
  const run = () => {
    void task().catch((error) => logBillingShadow(error));
  };
  try {
    after(run);
  } catch {
    run();
  }
}
