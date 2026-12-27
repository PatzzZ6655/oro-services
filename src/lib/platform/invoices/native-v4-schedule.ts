import { stageScheduleFromEx, type StageMoney, type StageSchedule } from "@/lib/platform/billing/invoice-copy";
import { deriveMoney } from "@/lib/platform/invoices/tokens";
import type { InvoiceKind } from "@/lib/platform/invoices/tokens";

export type NativeV4PaymentSchedule = {
  project: StageMoney;
  deposit: StageMoney;
  stage1: StageMoney;
  stage2: StageMoney;
  final: StageMoney;
  remainingAfterDeposit: StageMoney;
  stage: StageSchedule | null;
};

function parseLabelCents(value: string): number {
  const cleaned = value.replace(/,/g, "");
  const [whole, frac = ""] = cleaned.split(".");
  return Number(whole) * 100 + Number(frac.padEnd(2, "0").slice(0, 2));
}

function moneyFromCents(cents: number): StageMoney {
  const gst = Math.round(cents / 10);
  const label = (value: number) => {
    const whole = Math.floor(Math.abs(value) / 100);
    const frac = String(Math.abs(value) % 100).padStart(2, "0");
    return `${whole.toLocaleString("en-AU")}.${frac}`;
  };
  return { ex: label(cents), gst: label(gst), inc: label(cents + gst) };
}

/**
 * Deterministic 30/30/30/10 payment schedule used by every V4 helper.
 * Deposit is 30% of the project ex-GST total. Existing 7/30 day Deposit
 * terms stay a separate due-date concern and are not decided here.
 */
export function nativeV4PaymentSchedule(projectEx: string): NativeV4PaymentSchedule | null {
  const stage = stageScheduleFromEx(projectEx, "stage1", { deposit: true, stage1: true });
  if (!stage || stage.rows.length !== 4) return null;
  const deposit = stage.rows[0]!;
  const remainingCents = parseLabelCents(stage.project.ex) - parseLabelCents(deposit.ex);
  return {
    project: stage.project,
    deposit,
    stage1: stage.rows[1]!,
    stage2: stage.rows[2]!,
    final: stage.rows[3]!,
    remainingAfterDeposit: moneyFromCents(remainingCents),
    stage,
  };
}

export function nativeV4PaymentLines(kind: InvoiceKind, amountExGst: string): string[] {
  const money = deriveMoney(amountExGst);
  const schedule = nativeV4PaymentSchedule(amountExGst);
  if (!money || !schedule) throw new Error("A verified ex-GST amount is required.");
  if (kind === "deposit") {
    return [
      `Project Total (Excl. GST): ${schedule.project.ex}`,
      `Deposit (Excl. GST): ${schedule.deposit.ex}`,
      `GST (10%): ${schedule.deposit.gst}`,
      `Deposit (Incl. GST): ${schedule.deposit.inc}`,
      `Balance (Incl. GST): ${schedule.remainingAfterDeposit.inc}`,
    ];
  }
  if (kind === "stage1" || kind === "stage2") {
    const stage = stageScheduleFromEx(amountExGst, kind, { deposit: true, stage1: kind === "stage2" });
    if (!stage) throw new Error("A verified ex-GST amount is required.");
    return [
      `Project Total (Excl. GST): ${stage.project.ex}`,
      `GST (10%): ${stage.project.gst}`,
      `Total (Incl. GST): ${stage.project.inc}`,
      `Amount due now: ${stage.dueNowInc}`,
    ];
  }
  if (kind === "final") {
    return [
      `Subtotal (excl. GST): ${schedule.project.ex}`,
      `GST (10%): ${schedule.project.gst}`,
      `Total (incl. GST): ${schedule.project.inc}`,
      `Deposit already paid: ${schedule.deposit.inc}`,
      `Balance due: ${schedule.remainingAfterDeposit.inc}`,
    ];
  }
  return [
    `Subtotal (excl. GST): ${money.ex}`,
    `GST (10%): ${money.gst}`,
    `Total (incl. GST): ${money.inc}`,
  ];
}
