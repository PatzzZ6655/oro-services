/**
 * Default-OFF Stage 2 offline verification. Zero credentials, zero network.
 * Pass --run to execute local checks. Without --run the script exits after printing OFF status.
 */
import {
  invoiceGmailProductionApprovalEnabled,
  invoiceGmailProductionCustomerSendEnabled,
  invoiceGmailProductionReconcileEnabled,
  invoiceGmailProductionSendEnabled,
  invoiceGmailProductionStage2ProbeEnabled,
  invoiceGmailProductionSyntheticProbeEnabled,
  invoiceGmailProductionWatchdogEnabled,
  productionGmailCredentialsPresent,
} from "@/lib/platform/gmail-production/flags";

const run = process.argv.includes("--run");
const flags = {
  send: invoiceGmailProductionSendEnabled({}),
  reconcile: invoiceGmailProductionReconcileEnabled({}),
  approval: invoiceGmailProductionApprovalEnabled({}),
  customer: invoiceGmailProductionCustomerSendEnabled({}),
  synthetic: invoiceGmailProductionSyntheticProbeEnabled({}),
  stage2: invoiceGmailProductionStage2ProbeEnabled({}),
  watchdog: invoiceGmailProductionWatchdogEnabled({}),
  credentials: productionGmailCredentialsPresent({}),
};

const report = {
  ok: Object.values(flags).every((value) => value === false),
  defaultOff: true,
  ran: run,
  network: false,
  credentialsUsed: false,
  flags,
  note: "UNAPPROVED — offline ready only. This script never sends email and never contacts Neon, Vercel, or Google.",
};

if (!run) {
  console.log(JSON.stringify({ ...report, skipped: true, reason: "default_off" }, null, 2));
  process.exit(report.ok ? 0 : 1);
}

console.log(JSON.stringify(report, null, 2));
process.exit(report.ok ? 0 : 1);
