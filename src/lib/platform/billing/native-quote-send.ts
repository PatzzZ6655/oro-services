const testInboxes = new Set(["zhuyubskl@gmail.com", "zhuyubskl@hotmail.com"]);

/** Off unless the env is exactly 1. Real quote emails only. */
export function nativeQuoteSendEnabled(env: object = process.env): boolean {
  return (env as { PLATFORM_NATIVE_QUOTE_SEND?: string }).PLATFORM_NATIVE_QUOTE_SEND === "1";
}

export type NativeQuotePlan = {
  send: boolean;
  to: string;
  cc: "";
  bcc: "";
  writeNotion: boolean;
  message: string;
};

/** TEST jobs can send with the flag off. Real jobs send only when the flag is exactly 1. Notion fields Make watches stay unwritten for a TEST job. */
export function planNativeQuoteSend(input: { testJob: boolean; flagOn: boolean; to: string }): NativeQuotePlan {
  const quiet = (message: string): NativeQuotePlan => ({ send: false, to: "", cc: "", bcc: "", writeNotion: false, message });
  const to = input.to.trim().toLowerCase();
  if (input.testJob) {
    if (!testInboxes.has(to)) return quiet("No email was sent.");
    return { send: true, to, cc: "", bcc: "", writeNotion: false, message: "" };
  }
  if (!input.flagOn) return quiet("Real-job quote email is not switched on. Nothing was sent.");
  if (!to.includes("@")) return quiet("No email was sent.");
  return { send: true, to, cc: "", bcc: "", writeNotion: true, message: "" };
}
