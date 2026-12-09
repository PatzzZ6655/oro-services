import { nativePathOpen, realSwitchOn } from "@/lib/platform/real-switch";
import { isTestJob } from "@/lib/platform/test-job";

/** Off unless the env is exactly 1. */
export function nativeVouchersEnabled(env: object = process.env): boolean {
  return (env as { PLATFORM_NATIVE_VOUCHERS?: string }).PLATFORM_NATIVE_VOUCHERS === "1";
}

/** The library runs only for the TEST mobile 0430016655, and only when the flag is on. */
export function nativeVouchersAllowed(phones: readonly string[], env: object = process.env): boolean {
  return nativePathOpen({ enabled: nativeVouchersEnabled(env), testJob: phones.some((phone) => isTestJob(phone)), real: realSwitchOn(env, "vouchers") });
}

/** Three months after the Melbourne date, at the end of that day. */
export function voucherExpiresAt(now = new Date()): Date {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const pick = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? "0");
  return new Date(Date.UTC(pick("year"), pick("month") - 1 + 3, pick("day"), 23, 59, 59));
}

export function voucherNoteText(input: { code: string; amount: number; expiresAt: Date; status: "issued" | "redeemed" | "void" }): string {
  const when = input.expiresAt.toISOString().slice(0, 10);
  if (input.status === "issued") return `Voucher ${input.code} issued, $${input.amount}, expires ${when}.`;
  if (input.status === "redeemed") return `Voucher ${input.code} redeemed.`;
  return `Voucher ${input.code} voided.`;
}
