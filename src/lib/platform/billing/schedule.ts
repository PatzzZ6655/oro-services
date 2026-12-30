import { after } from "next/server.js";
import { logBillingShadow } from "@/lib/platform/billing/log";

/** Runs only after the response is built. A failure does not change that response. */
export async function scheduleBillingTee(task: () => Promise<void>, register: typeof after = after): Promise<void> {
  // Return the full promise to Next so the invocation is tracked until completion.
  const run = async () => {
    try { await task(); } catch (error) { logBillingShadow(error); }
  };
  try {
    register(run);
  } catch {
    await run();
  }
}
