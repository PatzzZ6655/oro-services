/** Unified synthetic isolation. platform.invoices uses `inactive`; platform.billing_docs uses `is_test`. */

export const STAGE2C_SYNTHETIC_INVOICE_NUMBERS = ["TEST_INV_S901", "TEST_INV_S902"] as const;
export const STAGE2C_SYNTHETIC_JOB_IDS = ["stage2c-synthetic-emoro", "stage2c-synthetic-emporo"] as const;
export const STAGE2C_SYNTHETIC_NOTION_IDS = ["stage2c-notion-s901", "stage2c-notion-s902"] as const;
export const STAGE2CD_SESSION_INVOICE_NUMBERS = ["TEST_INV_S921", "TEST_INV_S922"] as const;
export const STAGE2CD_SESSION_JOB_IDS = ["stage2cd-session-emoro", "stage2cd-session-emporo"] as const;
export const STAGE2CD_SESSION_NOTION_IDS = ["stage2cd-notion-s921", "stage2cd-notion-s922"] as const;
export const STAGE2_CONTROLLED_SYNTHETIC_INVOICE_NUMBERS = [
  ...STAGE2C_SYNTHETIC_INVOICE_NUMBERS,
  ...STAGE2CD_SESSION_INVOICE_NUMBERS,
] as const;
export const STAGE2_CONTROLLED_SYNTHETIC_JOB_IDS = [
  ...STAGE2C_SYNTHETIC_JOB_IDS,
  ...STAGE2CD_SESSION_JOB_IDS,
] as const;
export const STAGE2C_ORG_ID = "oro";
export const STAGE2_PROBE_RECIPIENT = "zhuyubskl@gmail.com";

export const STAGE2C_PINNED_FIXTURES = [
  {
    orgId: STAGE2C_ORG_ID,
    business: "emoro" as const,
    invoiceNumber: "TEST_INV_S901",
    jobId: "stage2c-synthetic-emoro",
    notionId: "stage2c-notion-s901",
  },
  {
    orgId: STAGE2C_ORG_ID,
    business: "emporo" as const,
    invoiceNumber: "TEST_INV_S902",
    jobId: "stage2c-synthetic-emporo",
    notionId: "stage2c-notion-s902",
  },
] as const;

export const STAGE2CD_SESSION_PINNED_FIXTURES = [
  {
    orgId: STAGE2C_ORG_ID,
    business: "emoro" as const,
    invoiceNumber: "TEST_INV_S921",
    jobId: "stage2cd-session-emoro",
    notionId: "stage2cd-notion-s921",
  },
  {
    orgId: STAGE2C_ORG_ID,
    business: "emporo" as const,
    invoiceNumber: "TEST_INV_S922",
    jobId: "stage2cd-session-emporo",
    notionId: "stage2cd-notion-s922",
  },
] as const;

export const STAGE2_CONTROLLED_PINNED_FIXTURES = [
  ...STAGE2C_PINNED_FIXTURES,
  ...STAGE2CD_SESSION_PINNED_FIXTURES,
] as const;

const CONTROLLED_INVOICE_SQL = STAGE2_CONTROLLED_SYNTHETIC_INVOICE_NUMBERS.map((value) => `'${value}'`).join(", ");
const CONTROLLED_JOB_SQL = STAGE2_CONTROLLED_SYNTHETIC_JOB_IDS.map((value) => `'${value}'`).join(", ");

export function flagTrue(value: unknown): boolean {
  return value === true || value === "t" || value === "true" || value === 1 || value === "1";
}

export function isTestInvoiceNumber(value: string | null | undefined): boolean {
  return /^TEST_INV_S\d+$/.test((value ?? "").trim());
}

export function isStage2cSyntheticNumber(value: string | null | undefined): boolean {
  return (STAGE2C_SYNTHETIC_INVOICE_NUMBERS as readonly string[]).includes((value ?? "").trim());
}

export function isStage2cdSessionSyntheticNumber(value: string | null | undefined): boolean {
  return (STAGE2CD_SESSION_INVOICE_NUMBERS as readonly string[]).includes((value ?? "").trim());
}

export function isControlledSyntheticNumber(value: string | null | undefined): boolean {
  return isStage2cSyntheticNumber(value) || isStage2cdSessionSyntheticNumber(value);
}

export function isStage2cSyntheticJobId(value: string | null | undefined): boolean {
  return (STAGE2C_SYNTHETIC_JOB_IDS as readonly string[]).includes((value ?? "").trim());
}

export function isStage2cdSessionSyntheticJobId(value: string | null | undefined): boolean {
  return (STAGE2CD_SESSION_JOB_IDS as readonly string[]).includes((value ?? "").trim());
}

export function pinnedStage2cFixture(invoiceNumber: string | null | undefined) {
  return STAGE2C_PINNED_FIXTURES.find((fixture) => fixture.invoiceNumber === (invoiceNumber ?? "").trim()) ?? null;
}

export function pinnedStage2cdSessionFixture(invoiceNumber: string | null | undefined) {
  return STAGE2CD_SESSION_PINNED_FIXTURES.find((fixture) => fixture.invoiceNumber === (invoiceNumber ?? "").trim()) ?? null;
}

export function pinnedControlledSyntheticFixture(invoiceNumber: string | null | undefined) {
  return STAGE2_CONTROLLED_PINNED_FIXTURES.find((fixture) => fixture.invoiceNumber === (invoiceNumber ?? "").trim()) ?? null;
}

function matchesPinnedFixture(
  fixture: { jobId: string; notionId: string; business: string; orgId: string } | null,
  input: {
    isTest?: unknown;
    inactive?: unknown;
    jobId?: string | null;
    notionId?: string | null;
    business?: string | null;
    orgId?: string | null;
  },
): boolean {
  if (!fixture) return false;
  if (!flagTrue(input.isTest) || !flagTrue(input.inactive)) return false;
  if ((input.jobId ?? "").trim() !== fixture.jobId) return false;
  if ((input.notionId ?? "").trim() !== fixture.notionId) return false;
  if ((input.business ?? "").trim() !== fixture.business) return false;
  if ((input.orgId ?? "").trim() !== fixture.orgId) return false;
  return true;
}

/** Stage 2C send binding. Every pinned identity field is required. */
export function isUnifiedSyntheticRecord(input: {
  isTest?: unknown;
  inactive?: unknown;
  invoiceNumber?: string | null;
  jobId?: string | null;
  notionId?: string | null;
  business?: string | null;
  orgId?: string | null;
}): boolean {
  return matchesPinnedFixture(pinnedControlledSyntheticFixture(input.invoiceNumber), input);
}

/** Stage 1 isolated probe records remain TEST_INV_S* + is_test + inactive, excluding Stage 2C pins. */
export function isStage1IsolatedSyntheticRecord(input: {
  isTest?: unknown;
  inactive?: unknown;
  invoiceNumber?: string | null;
}): boolean {
  return flagTrue(input.isTest) && flagTrue(input.inactive) && isTestInvoiceNumber(input.invoiceNumber);
}

/** Production, handler, and real-transport synthetic sends accept only the pinned fixtures. */
export function isSyntheticSendRecord(input: {
  isTest?: unknown;
  inactive?: unknown;
  invoiceNumber?: string | null;
  jobId?: string | null;
  notionId?: string | null;
  business?: string | null;
  orgId?: string | null;
}): boolean {
  return isUnifiedSyntheticRecord(input);
}

export const SQL_INVOICE_PRODUCTION_VISIBLE = `coalesce(inactive, false) = false AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_S%'`;
export const SQL_INVOICE_PRODUCTION_VISIBLE_I = `coalesce(i.inactive, false) = false AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_S%'`;
export const SQL_BILLING_DOC_EXCLUDE_STAGE2C = `coalesce(d.number, '') NOT IN (${CONTROLLED_INVOICE_SQL}) AND coalesce(d.job_id, '') NOT IN (${CONTROLLED_JOB_SQL})`;
export const SQL_INVOICE_EXCLUDE_STAGE2C = `coalesce(invoice_number, '') NOT IN (${CONTROLLED_INVOICE_SQL}) AND coalesce(job_id, '') NOT IN (${CONTROLLED_JOB_SQL}) AND coalesce(inactive, false) = false`;
export const SQL_INVOICE_EXCLUDE_STAGE2C_I = `coalesce(i.invoice_number, '') NOT IN (${CONTROLLED_INVOICE_SQL}) AND coalesce(i.job_id, '') NOT IN (${CONTROLLED_JOB_SQL}) AND coalesce(i.inactive, false) = false`;
export const SQL_JOB_EXCLUDE_STAGE2C = `coalesce(notion_id, '') NOT IN (${CONTROLLED_JOB_SQL})`;
export const SQL_JOB_EXCLUDE_STAGE2C_J = `coalesce(j.notion_id, '') NOT IN (${CONTROLLED_JOB_SQL})`;
export const SQL_CONTROLLED_INVOICE_NUMBERS = CONTROLLED_INVOICE_SQL;
export const SQL_CONTROLLED_JOB_IDS = CONTROLLED_JOB_SQL;
