import { createHash } from "node:crypto";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { sha256PdfBytes } from "@/lib/platform/invoices/native-v4-exported-pdf";
import {
  STAGE2C_ORG_ID,
  STAGE2C_SYNTHETIC_INVOICE_NUMBERS,
  STAGE2_PROBE_RECIPIENT,
  runScopedSessionFixtureIdentity,
} from "@/lib/platform/invoices/synthetic-isolation";

export const STAGE2C_FIXTURE_ALLOWLIST = STAGE2C_SYNTHETIC_INVOICE_NUMBERS;

export type Stage2cFixture = {
  invoiceNumber: string;
  business: "emoro" | "emporo";
  jobId: string;
  notionId: string;
  taxPdf: Buffer;
  companionPdf: Buffer;
  taxSha256: string;
  companionSha256: string;
};

async function watermarkedPdf(label: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.setTitle(label);
  doc.setAuthor("ORO Stage 2C synthetic fixture");
  doc.setCreationDate(new Date("2026-12-28T00:00:00.000Z"));
  doc.setModificationDate(new Date("2026-12-28T00:00:00.000Z"));
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText("SYNTHETIC / NOT A REAL INVOICE", {
    x: 72,
    y: 760,
    size: 16,
    font,
    color: rgb(0.7, 0, 0),
  });
  page.drawText(label, { x: 72, y: 720, size: 12, font, color: rgb(0, 0, 0) });
  page.drawText(`Recipient lock: ${STAGE2_PROBE_RECIPIENT}`, { x: 72, y: 700, size: 10, font });
  page.drawText(`Org: ${STAGE2C_ORG_ID}`, { x: 72, y: 684, size: 10, font });
  return Buffer.from(await doc.save({ useObjectStreams: false }));
}

async function buildFixtures(
  specs: Array<{
    invoiceNumber: Stage2cFixture["invoiceNumber"];
    business: "emoro" | "emporo";
    jobId: string;
    notionId: string;
  }>,
): Promise<Stage2cFixture[]> {
  const fixtures: Stage2cFixture[] = [];
  for (const spec of specs) {
    const taxPdf = await watermarkedPdf(`${spec.invoiceNumber} Tax Invoice SYNTHETIC`);
    const companionPdf = await watermarkedPdf(`${spec.invoiceNumber} Work Summary SYNTHETIC`);
    fixtures.push({
      ...spec,
      taxPdf,
      companionPdf,
      taxSha256: sha256PdfBytes(taxPdf),
      companionSha256: sha256PdfBytes(companionPdf),
    });
  }
  return fixtures;
}

export async function buildStage2cFixtures(): Promise<Stage2cFixture[]> {
  return buildFixtures([
    { invoiceNumber: "TEST_INV_S901", business: "emoro", jobId: "stage2c-synthetic-emoro", notionId: "stage2c-notion-s901" },
    { invoiceNumber: "TEST_INV_S902", business: "emporo", jobId: "stage2c-synthetic-emporo", notionId: "stage2c-notion-s902" },
  ]);
}

export async function buildStage2cdSessionFixtures(runId = "recovery-run-1"): Promise<Stage2cFixture[]> {
  return buildFixtures([
    runScopedSessionFixtureIdentity(runId, "emoro"),
    runScopedSessionFixtureIdentity(runId, "emporo"),
  ]);
}

export async function buildControlledSyntheticFixtures(runId = "recovery-run-1"): Promise<Stage2cFixture[]> {
  return [...await buildStage2cFixtures(), ...await buildStage2cdSessionFixtures(runId)];
}

export function fixtureFingerprint(fixture: Stage2cFixture): string {
  return createHash("sha256")
    .update(`${fixture.invoiceNumber}|${fixture.taxSha256}|${fixture.companionSha256}`)
    .digest("hex");
}
