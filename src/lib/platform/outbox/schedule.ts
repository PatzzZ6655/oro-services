import { UNDO_SEND_WINDOW_MS, immediateEmailChannels } from "@/lib/platform/outbox/types";

export function isImmediateEmailChannel(channel: string, immediate = false): boolean {
  if (immediate) return true;
  const value = channel.trim().toLowerCase();
  return (immediateEmailChannels as readonly string[]).includes(value);
}

/** Standard mail: now + 10 minutes. OTP, urgent, and immediate: now. */
export function scheduledSendAt(now: Date, channel: string, immediate = false): Date {
  if (isImmediateEmailChannel(channel, immediate)) return new Date(now.getTime());
  return new Date(now.getTime() + UNDO_SEND_WINDOW_MS);
}

export function undoWindowOpen(row: { status: string; scheduledSendAt: string; claimedAt: string | null }, now: Date): boolean {
  if (row.status !== "queued" || row.claimedAt) return false;
  return Date.parse(row.scheduledSendAt) > now.getTime();
}
