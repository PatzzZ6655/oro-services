/** Unified synthetic isolation. platform.invoices uses `inactive`; platform.billing_docs uses `is_test`. */

export const STAGE2C_SYNTHETIC_INVOICE_NUMBERS = ["TEST_INV_S901", "TEST_INV_S902"] as const;
export const STAGE2C_SYNTHETIC_JOB_IDS = ["stage2c-synthetic-emoro", "stage2c-synthetic-emporo"] as const;
export const STAGE2C_SYNTHETIC_NOTION_IDS = ["stage2c-notion-s901", "stage2c-notion-s902"] as const;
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

export function flagTrue(value: unknown): boolean {
  return value === true || value === "t" || value === "true" || value === 1 || value === "1";
}

export function isTestInvoiceNumber(value: string | null | undefined): boolean {
  return /^TEST_INV_S\d+$/.test((value ?? "").trim());
}

export function isStage2cSyntheticNumber(value: string | null | undefined): boolean {
  return (STAGE2C_SYNTHETIC_INVOICE_NUMBERS as readonly string[]).includes((value ?? "").trim());
}

export function isStage2cSyntheticJobId(value: string | null | undefined): boolean {
  return (STAGE2C_SYNTHETIC_JOB_IDS as readonly string[]).includes((value ?? "").trim());
}

export function pinnedStage2cFixture(invoiceNumber: string | null | undefined) {
  return STAGE2C_PINNED_FIXTURES.find((fixture) => fixture.invoiceNumber === (invoiceNumber ?? "").trim()) ?? null;
}

/** Stage 2C send binding. Arbitrary TEST_INV_S* or missing job/notion IDs never qualify. */
export function isUnifiedSyntheticRecord(input: {
  isTest?: unknown;
  inactive?: unknown;
  invoiceNumber?: string | null;
  jobId?: string | null;
  notionId?: string | null;
  business?: string | null;
  orgId?: string | null;
}): boolean {
  if (!flagTrue(input.isTest) || !flagTrue(input.inactive)) return false;
  const fixture = pinnedStage2cFixture(input.invoiceNumber);
  if (!fixture) return false;
  if ((input.jobId ?? "").trim() !== fixture.jobId) return false;
  if (input.notionId != null && input.notionId !== "" && input.notionId.trim() !== fixture.notionId) return false;
  if (input.business != null && input.business !== "" && input.business !== fixture.business) return false;
  if (input.orgId != null && input.orgId !== "" && input.orgId !== fixture.orgId) return false;
  return true;
}

/** Stage 1 isolated probe records remain TEST_INV_S* + is_test + inactive, excluding Stage 2C pins. */
export function isStage1IsolatedSyntheticRecord(input: {
  isTest?: unknown;
  inactive?: unknown;
  invoiceNumber?: string | null;
}): boolean {
  return flagTrue(input.isTest) && flagTrue(input.inactive) && isTestInvoiceNumber(input.invoiceNumber);
}

export function isSyntheticSendRecord(input: {
  isTest?: unknown;
  inactive?: unknown;
  invoiceNumber?: string | null;
  jobId?: string | null;
  notionId?: string | null;
  business?: string | null;
  orgId?: string | null;
}): boolean {
  if (isStage2cSyntheticNumber(input.invoiceNumber) || isStage2cSyntheticJobId(input.jobId)) {
    return isUnifiedSyntheticRecord(input);
  }
  return isStage1IsolatedSyntheticRecord(input);
}

export const SQL_INVOICE_PRODUCTION_VISIBLE = `coalesce(inactive, false) = false AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_S%'`;
export const SQL_INVOICE_PRODUCTION_VISIBLE_I = `coalesce(i.inactive, false) = false AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_S%'`;
export const SQL_BILLING_DOC_EXCLUDE_STAGE2C = `coalesce(d.number, '') NOT IN ('TEST_INV_S901', 'TEST_INV_S902') AND coalesce(d.job_id, '') NOT IN ('stage2c-synthetic-emoro', 'stage2c-synthetic-emporo')`;
export const SQL_INVOICE_EXCLUDE_STAGE2C = `coalesce(invoice_number, '') NOT IN ('TEST_INV_S901', 'TEST_INV_S902') AND coalesce(job_id, '') NOT IN ('stage2c-synthetic-emoro', 'stage2c-synthetic-emporo') AND coalesce(inactive, false) = false`;
export const SQL_INVOICE_EXCLUDE_STAGE2C_I = `coalesce(i.invoice_number, '') NOT IN ('TEST_INV_S901', 'TEST_INV_S902') AND coalesce(i.job_id, '') NOT IN ('stage2c-synthetic-emoro', 'stage2c-synthetic-emporo') AND coalesce(i.inactive, false) = false`;
export const SQL_JOB_EXCLUDE_STAGE2C = `coalesce(notion_id, '') NOT IN ('stage2c-synthetic-emoro', 'stage2c-synthetic-emporo')`;
export const SQL_JOB_EXCLUDE_STAGE2C_J = `coalesce(j.notion_id, '') NOT IN ('stage2c-synthetic-emoro', 'stage2c-synthetic-emporo')`;
