/** Default OFF. Only the exact string `true` enables a production Gmail gate. */
export const INVOICE_GMAIL_PRODUCTION_SEND_FLAG = "INVOICE_GMAIL_PRODUCTION_SEND_ENABLED";
export const INVOICE_GMAIL_PRODUCTION_RECONCILE_FLAG = "INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED";
export const INVOICE_GMAIL_PRODUCTION_APPROVAL_FLAG = "INVOICE_GMAIL_PRODUCTION_APPROVAL_ENABLED";
export const INVOICE_GMAIL_PRODUCTION_FAMILY_BARRIER_FLAG = "INVOICE_GMAIL_PRODUCTION_FAMILY_BARRIER_ENABLED";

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

/** Barrier is required whenever production send is on, and can be enabled first for cutover. */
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
  return true;
}

export function productionGmailSendReady(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return invoiceGmailProductionSendEnabled(env) && productionGmailCredentialsPresent(env);
}
