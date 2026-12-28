/** Unified synthetic isolation. platform.invoices uses `inactive`; platform.billing_docs uses `is_test`. */

export const STAGE2C_SYNTHETIC_INVOICE_NUMBERS = ["TEST_INV_S901", "TEST_INV_S902"] as const;
export const STAGE2C_SYNTHETIC_JOB_IDS = ["stage2c-synthetic-emoro", "stage2c-synthetic-emporo"] as const;
export const STAGE2C_ORG_ID = "oro";
export const STAGE2_PROBE_RECIPIENT = "zhuyubskl@gmail.com";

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

/** Creation-time isolation: billing_docs.is_test, invoices.inactive, and TEST_INV_S* together. */
export function isUnifiedSyntheticRecord(input: {
  isTest?: unknown;
  inactive?: unknown;
  invoiceNumber?: string | null;
  jobId?: string | null;
}): boolean {
  if (!flagTrue(input.isTest)) return false;
  if (!flagTrue(input.inactive)) return false;
  if (!isTestInvoiceNumber(input.invoiceNumber)) return false;
  if (input.jobId != null && input.jobId !== "" && isStage2cSyntheticJobId(input.jobId)) return true;
  return isTestInvoiceNumber(input.invoiceNumber);
}

/** Production invoice rows that must stay visible. Real EMB/EMP numbers with inactive=false are unchanged. */
export const SQL_INVOICE_PRODUCTION_VISIBLE = `coalesce(inactive, false) = false AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_S%'`;
export const SQL_INVOICE_PRODUCTION_VISIBLE_I = `coalesce(i.inactive, false) = false AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_S%'`;

/** Stage 2C fixtures and inactive synthetic invoices never enter reminder/export scans. */
export const SQL_BILLING_DOC_EXCLUDE_STAGE2C = `coalesce(d.number, '') NOT IN ('TEST_INV_S901', 'TEST_INV_S902') AND coalesce(d.job_id, '') NOT IN ('stage2c-synthetic-emoro', 'stage2c-synthetic-emporo')`;

export const SQL_INVOICE_EXCLUDE_STAGE2C = `coalesce(invoice_number, '') NOT IN ('TEST_INV_S901', 'TEST_INV_S902') AND coalesce(job_id, '') NOT IN ('stage2c-synthetic-emoro', 'stage2c-synthetic-emporo') AND coalesce(inactive, false) = false`;
export const SQL_INVOICE_EXCLUDE_STAGE2C_I = `coalesce(i.invoice_number, '') NOT IN ('TEST_INV_S901', 'TEST_INV_S902') AND coalesce(i.job_id, '') NOT IN ('stage2c-synthetic-emoro', 'stage2c-synthetic-emporo') AND coalesce(i.inactive, false) = false`;
