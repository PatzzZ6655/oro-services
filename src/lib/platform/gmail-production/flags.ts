/** Default OFF. Only the exact string `true` enables a production Gmail gate. */
export const INVOICE_GMAIL_PRODUCTION_SEND_FLAG = "INVOICE_GMAIL_PRODUCTION_SEND_ENABLED";
export const INVOICE_GMAIL_PRODUCTION_RECONCILE_FLAG = "INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED";
export const INVOICE_GMAIL_PRODUCTION_APPROVAL_FLAG = "INVOICE_GMAIL_PRODUCTION_APPROVAL_ENABLED";
export const INVOICE_GMAIL_PRODUCTION_FAMILY_BARRIER_FLAG = "INVOICE_GMAIL_PRODUCTION_FAMILY_BARRIER_ENABLED";
export const INVOICE_GMAIL_PRODUCTION_CUSTOMER_SEND_FLAG = "INVOICE_GMAIL_PRODUCTION_CUSTOMER_SEND_ENABLED";
export const INVOICE_GMAIL_PRODUCTION_SYNTHETIC_PROBE_FLAG = "INVOICE_GMAIL_PRODUCTION_SYNTHETIC_PROBE_ENABLED";
export const INVOICE_GMAIL_PRODUCTION_STAGE2_PROBE_FLAG = "INVOICE_GMAIL_PRODUCTION_STAGE2_PROBE_ENABLED";
export const INVOICE_GMAIL_PRODUCTION_WATCHDOG_FLAG = "INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED";
export const INVOICE_GMAIL_PRODUCTION_LEGACY_VOID_FLAG = "INVOICE_GMAIL_PRODUCTION_LEGACY_VOID_ENABLED";

export const INVOICE_GMAIL_PRODUCTION_CLIENT_ID_ENV = "INVOICE_GMAIL_PRODUCTION_CLIENT_ID";
export const INVOICE_GMAIL_PRODUCTION_CLIENT_SECRET_ENV = "INVOICE_GMAIL_PRODUCTION_CLIENT_SECRET";
export const INVOICE_GMAIL_PRODUCTION_REFRESH_TOKEN_ENV = "INVOICE_GMAIL_PRODUCTION_REFRESH_TOKEN";
export const INVOICE_GMAIL_PRODUCTION_MAILBOX_ENV = "INVOICE_GMAIL_PRODUCTION_MAILBOX";
export const INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE_ENV = "INVOICE_GMAIL_PRODUCTION_OAUTH_SCOPE";
export const INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE_ENV = "INVOICE_GMAIL_PRODUCTION_RECONCILE_MODE";

/** Isolated A9B test project. Production OAuth must never use this client. */
export const ISOLATED_A9B_TEST_PROJECT_NUMBER = "865378277531";

function exactTrue(env: Record<string, string | undefined>, name: string): boolean {
  return env[name] === "true";
}

export function invoiceGmailProductionSendEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return exactTrue(env, INVOICE_GMAIL_PRODUCTION_SEND_FLAG);
}

export function invoiceGmailProductionReconcileEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return exactTrue(env, INVOICE_GMAIL_PRODUCTION_RECONCILE_FLAG);
}

export function invoiceGmailProductionApprovalEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return exactTrue(env, INVOICE_GMAIL_PRODUCTION_APPROVAL_FLAG);
}

export function invoiceGmailProductionCustomerSendEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return exactTrue(env, INVOICE_GMAIL_PRODUCTION_CUSTOMER_SEND_FLAG);
}

export function invoiceGmailProductionSyntheticProbeEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return exactTrue(env, INVOICE_GMAIL_PRODUCTION_SYNTHETIC_PROBE_FLAG);
}

export function invoiceGmailProductionStage2ProbeEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return exactTrue(env, INVOICE_GMAIL_PRODUCTION_STAGE2_PROBE_FLAG);
}

export function invoiceGmailProductionWatchdogEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return exactTrue(env, INVOICE_GMAIL_PRODUCTION_WATCHDOG_FLAG);
}

export function invoiceGmailProductionLegacyVoidEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return exactTrue(env, INVOICE_GMAIL_PRODUCTION_LEGACY_VOID_FLAG);
}

/** Barrier flag remains independently default OFF. When 068 exists, legacy SMTP still checks the barrier. */
export function invoiceGmailFamilyBarrierEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return exactTrue(env, INVOICE_GMAIL_PRODUCTION_FAMILY_BARRIER_FLAG)
    || invoiceGmailProductionSendEnabled(env);
}

export function productionGmailCredentialsPresent(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const clientId = (env[INVOICE_GMAIL_PRODUCTION_CLIENT_ID_ENV] ?? "").trim();
  const clientSecret = (env[INVOICE_GMAIL_PRODUCTION_CLIENT_SECRET_ENV] ?? "").trim();
  const refresh = (env[INVOICE_GMAIL_PRODUCTION_REFRESH_TOKEN_ENV] ?? "").trim();
  const mailbox = (env[INVOICE_GMAIL_PRODUCTION_MAILBOX_ENV] ?? "").trim();
  if (!clientId || !clientSecret || !refresh || !mailbox.includes("@")) return false;
  if (clientId.includes(ISOLATED_A9B_TEST_PROJECT_NUMBER)) return false;
  const driveClient = (env.GOOGLE_CLIENT_ID ?? "").trim();
  const driveSecret = (env.GOOGLE_CLIENT_SECRET ?? "").trim();
  const driveRefresh = (env.GOOGLE_DRIVE_REFRESH_TOKEN ?? "").trim();
  if (driveClient && clientId === driveClient) return false;
  if (driveSecret && clientSecret === driveSecret) return false;
  if (driveRefresh && refresh === driveRefresh) return false;
  return true;
}

/** Stage 2 recipient lock. Hotmail is intentionally excluded. */
export const PAT_PRIVATE_TEST_INBOXES = [
  "zhuyubskl@gmail.com",
] as const;

export function isPatPrivateTestInbox(value: string): boolean {
  return (PAT_PRIVATE_TEST_INBOXES as readonly string[]).includes(value.trim().toLowerCase());
}

/** Exclusive: STAGE2_PROBE_ENABLED=true rejects every write mode even if other flags are accidentally on. */
export function invoiceGmailProductionStage2bProbeOnly(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return invoiceGmailProductionStage2ProbeEnabled(env);
}

export function invoiceGmailProductionStage2ProbeFlagsClean(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return invoiceGmailProductionStage2ProbeEnabled(env)
    && !invoiceGmailProductionSendEnabled(env)
    && !invoiceGmailProductionCustomerSendEnabled(env)
    && !invoiceGmailProductionReconcileEnabled(env);
}

export function productionGmailSendReady(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return invoiceGmailProductionSendEnabled(env) && productionGmailCredentialsPresent(env);
}
