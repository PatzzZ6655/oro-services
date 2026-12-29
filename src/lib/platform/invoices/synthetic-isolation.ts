/** Unified synthetic isolation. platform.invoices uses `inactive`; platform.billing_docs uses `is_test`. */
import { createHash } from "node:crypto";

export const STAGE2C_SYNTHETIC_INVOICE_NUMBERS = ["TEST_INV_S901", "TEST_INV_S902"] as const;
export const STAGE2C_SYNTHETIC_JOB_IDS = ["stage2c-synthetic-emoro", "stage2c-synthetic-emporo"] as const;
export const STAGE2C_SYNTHETIC_NOTION_IDS = ["stage2c-notion-s901", "stage2c-notion-s902"] as const;
export const STAGE2C_ORG_ID = "oro";
export const STAGE2_PROBE_RECIPIENT = "zhuyubskl@gmail.com";
export const LEGACY_ABORTED_S901_OUTBOX_ID = "144e4f05-af05-4be6-bf6b-92acbd3621dc";
export const LEGACY_ABORTED_S901_APPROVAL_ID = "6b4f2690-053a-4535-937f-2d205f154c87";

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
  return /^TEST_INV_[SR]\d+$/.test((value ?? "").trim());
}

export function isStage2cSyntheticNumber(value: string | null | undefined): boolean {
  return (STAGE2C_SYNTHETIC_INVOICE_NUMBERS as readonly string[]).includes((value ?? "").trim());
}

export function isStage2cdSessionSyntheticNumber(value: string | null | undefined): boolean {
  return /^TEST_INV_R\d+$/.test((value ?? "").trim());
}

export function isControlledSyntheticNumber(value: string | null | undefined): boolean {
  return isStage2cSyntheticNumber(value) || isStage2cdSessionSyntheticNumber(value);
}

export function isStage2cSyntheticJobId(value: string | null | undefined): boolean {
  return (STAGE2C_SYNTHETIC_JOB_IDS as readonly string[]).includes((value ?? "").trim());
}

export function isStage2cdSessionSyntheticJobId(value: string | null | undefined): boolean {
  return /^stage2cd-[a-zA-Z0-9]+-(emoro|emporo)$/.test((value ?? "").trim());
}

export function pinnedStage2cFixture(invoiceNumber: string | null | undefined) {
  return STAGE2C_PINNED_FIXTURES.find((fixture) => fixture.invoiceNumber === (invoiceNumber ?? "").trim()) ?? null;
}

export function runScopedSessionFixtureIdentity(runId: string, business: "emoro" | "emporo") {
  const normalized = runId.trim();
  if (!normalized) throw new Error("run_id_required");
  const digest = createHash("sha256").update(normalized).digest();
  const token = digest.subarray(0, 8).toString("hex");
  const digits = String((digest.readUInt32BE(8) % 900000000) + 100000000);
  return {
    orgId: STAGE2C_ORG_ID,
    business,
    invoiceNumber: `TEST_INV_R${digits}${business === "emoro" ? "1" : "2"}`,
    jobId: `stage2cd-${token}-${business}`,
    notionId: `stage2cd-notion-${token}-${business}`,
  };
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
  if (matchesPinnedFixture(pinnedStage2cFixture(input.invoiceNumber), input)) return true;
  if (!isStage2cdSessionSyntheticNumber(input.invoiceNumber)) return false;
  if (!flagTrue(input.isTest) || !flagTrue(input.inactive)) return false;
  if (!isStage2cdSessionSyntheticJobId(input.jobId)) return false;
  if (!/^stage2cd-notion-[a-zA-Z0-9]+-(emoro|emporo)$/.test((input.notionId ?? "").trim())) return false;
  if ((input.business ?? "").trim() !== "emoro" && (input.business ?? "").trim() !== "emporo") return false;
  if ((input.orgId ?? "").trim() !== STAGE2C_ORG_ID) return false;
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

export const SQL_INVOICE_PRODUCTION_VISIBLE = `coalesce(inactive, false) = false AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_S%' AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_R0%' AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_R1%' AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_R2%' AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_R3%' AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_R4%' AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_R5%' AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_R6%' AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_R7%' AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_R8%' AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_R9%'`;
export const SQL_INVOICE_PRODUCTION_VISIBLE_I = `coalesce(i.inactive, false) = false AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_S%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R0%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R1%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R2%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R3%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R4%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R5%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R6%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R7%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R8%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R9%'`;
export const SQL_BILLING_DOC_EXCLUDE_STAGE2C = `coalesce(d.number, '') NOT IN ('TEST_INV_S901', 'TEST_INV_S902') AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R0%' AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R1%' AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R2%' AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R3%' AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R4%' AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R5%' AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R6%' AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R7%' AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R8%' AND coalesce(d.number, '') NOT LIKE 'TEST_INV_R9%' AND coalesce(d.job_id, '') NOT IN ('stage2c-synthetic-emoro', 'stage2c-synthetic-emporo') AND coalesce(d.job_id, '') NOT LIKE 'stage2cd-%-emoro' AND coalesce(d.job_id, '') NOT LIKE 'stage2cd-%-emporo'`;
export const SQL_INVOICE_EXCLUDE_STAGE2C = `coalesce(invoice_number, '') NOT IN ('TEST_INV_S901', 'TEST_INV_S902') AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_R0%' AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_R1%' AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_R2%' AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_R3%' AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_R4%' AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_R5%' AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_R6%' AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_R7%' AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_R8%' AND coalesce(invoice_number, '') NOT LIKE 'TEST_INV_R9%' AND coalesce(job_id, '') NOT IN ('stage2c-synthetic-emoro', 'stage2c-synthetic-emporo') AND coalesce(job_id, '') NOT LIKE 'stage2cd-%-emoro' AND coalesce(job_id, '') NOT LIKE 'stage2cd-%-emporo' AND coalesce(inactive, false) = false`;
export const SQL_INVOICE_EXCLUDE_STAGE2C_I = `coalesce(i.invoice_number, '') NOT IN ('TEST_INV_S901', 'TEST_INV_S902') AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R0%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R1%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R2%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R3%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R4%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R5%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R6%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R7%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R8%' AND coalesce(i.invoice_number, '') NOT LIKE 'TEST_INV_R9%' AND coalesce(i.job_id, '') NOT IN ('stage2c-synthetic-emoro', 'stage2c-synthetic-emporo') AND coalesce(i.job_id, '') NOT LIKE 'stage2cd-%-emoro' AND coalesce(i.job_id, '') NOT LIKE 'stage2cd-%-emporo' AND coalesce(i.inactive, false) = false`;
export const SQL_JOB_EXCLUDE_STAGE2C = `coalesce(notion_id, '') NOT IN ('stage2c-synthetic-emoro', 'stage2c-synthetic-emporo') AND coalesce(notion_id, '') NOT LIKE 'stage2cd-%-emoro' AND coalesce(notion_id, '') NOT LIKE 'stage2cd-%-emporo'`;
export const SQL_JOB_EXCLUDE_STAGE2C_J = `coalesce(j.notion_id, '') NOT IN ('stage2c-synthetic-emoro', 'stage2c-synthetic-emporo') AND coalesce(j.notion_id, '') NOT LIKE 'stage2cd-%-emoro' AND coalesce(j.notion_id, '') NOT LIKE 'stage2cd-%-emporo'`;
