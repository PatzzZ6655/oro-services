import { sha256Hex } from "@/lib/platform/quotes/online/hash";
import { sourceKeyFor } from "@/lib/platform/sweep/router";
import type { SweepSourceItem } from "@/lib/platform/sweep/types";

const sampleContentBySourceKey = new Map<string, string>();

function item(patch: SweepSourceItem, content: string): SweepSourceItem {
  sampleContentBySourceKey.set(sourceKeyFor(patch.sourceAccount, patch.sourceType, patch.externalId), content);
  return { ...patch, contentSha256: sha256Hex(content), sizeBytes: patch.sizeBytes || content.length };
}

export function sampleSweepBytesFor(sourceKey: string): Uint8Array | undefined {
  const content = sampleContentBySourceKey.get(sourceKey);
  if (content === undefined) {
    sampleSweepItems();
  }
  const resolved = sampleContentBySourceKey.get(sourceKey);
  return resolved === undefined ? undefined : new TextEncoder().encode(resolved);
}

/** Preview catalog used when Gmail or Drive credentials are absent. Read-only sample metadata only. */
export function sampleSweepItems(): SweepSourceItem[] {
  const passportCopy = "expired-chinese-passport-bytes";
  return [
    item({
      sourceType: "gmail_attachment",
      sourceAccount: "pat.personal@example.com",
      externalId: "msg-passport-expired/att-1",
      filename: "expired-chinese-passport.pdf",
      mimeType: "application/pdf",
      sizeBytes: 0,
      contentSha256: "",
      subject: "Expired Chinese passport scan",
      snippet: "Passport number PA1234567 expired 2019. Keep the old identity record.",
      from: "pat.personal@example.com",
    }, passportCopy),
    item({
      sourceType: "google_drive_file",
      sourceAccount: "pat.z@orosvc.com",
      externalId: "drive-passport-dup",
      filename: "expired-chinese-passport-copy.pdf",
      mimeType: "application/pdf",
      sizeBytes: 0,
      contentSha256: "",
      folderPath: "Inbox scans",
      textHint: "Expired Chinese passport duplicate bytes",
    }, passportCopy),
    item({
      sourceType: "gmail_attachment",
      sourceAccount: "pat.personal@example.com",
      externalId: "msg-licence/att-1",
      filename: "victorian-driver-licence.pdf",
      mimeType: "application/pdf",
      sizeBytes: 0,
      contentSha256: "",
      subject: "Driver licence renewal",
      snippet: "Licence number 123456789 BSB 063-000 account 12345678",
    }, "driver-licence-v1"),
    item({
      sourceType: "gmail_attachment",
      sourceAccount: "pat.personal@example.com",
      externalId: "msg-licence/att-2",
      filename: "victorian-driver-licence.pdf",
      mimeType: "application/pdf",
      sizeBytes: 0,
      contentSha256: "",
      subject: "Driver licence renewal",
      snippet: "Updated licence scan with a new photo. Licence number 123456789",
    }, "driver-licence-v2"),
    item({
      sourceType: "gmail_attachment",
      sourceAccount: "pat.personal@example.com",
      externalId: "msg-medicare/att-1",
      filename: "medicare-card.pdf",
      mimeType: "application/pdf",
      sizeBytes: 0,
      contentSha256: "",
      subject: "Medicare card",
      snippet: "Medicare 2123 45670 1",
    }, "medicare-card"),
    item({
      sourceType: "gmail_attachment",
      sourceAccount: "pat.personal@example.com",
      externalId: "msg-tfn/att-1",
      filename: "tfn-notice.pdf",
      mimeType: "application/pdf",
      sizeBytes: 0,
      contentSha256: "",
      subject: "Tax file number notice",
      snippet: "TFN 123 456 789 for personal tax",
    }, "tfn-notice"),
    item({
      sourceType: "google_drive_file",
      sourceAccount: "pat.z@orosvc.com",
      externalId: "drive-smsf",
      filename: "smsf-bank-statement.pdf",
      mimeType: "application/pdf",
      sizeBytes: 0,
      contentSha256: "",
      folderPath: "Personal finance",
      textHint: "SMSF bank statement BSB 083-004 account 99887766",
    }, "smsf-statement"),
    item({
      sourceType: "gmail_attachment",
      sourceAccount: "info.emoro@orosvc.com",
      externalId: "msg-emoro-asic/att-1",
      filename: "Emoro-ASIC-company-registration.pdf",
      mimeType: "application/pdf",
      sizeBytes: 0,
      contentSha256: "",
      subject: "Emoro Building company registration",
      snippet: "ASIC company registration extract for Emoro Building",
    }, "emoro-asic"),
    item({
      sourceType: "gmail_attachment",
      sourceAccount: "info.emporo@orosvc.com",
      externalId: "msg-emporo-licence/att-1",
      filename: "Emporo-plumbing-licence.pdf",
      mimeType: "application/pdf",
      sizeBytes: 0,
      contentSha256: "",
      subject: "Emporo Plumbing licence",
      snippet: "Emporo Plumbing trade licence certificate",
    }, "emporo-licence"),
    item({
      sourceType: "google_drive_file",
      sourceAccount: "pat.z@orosvc.com",
      externalId: "drive-vehicle-2ex6yy",
      filename: "2EX6YY-rego.pdf",
      mimeType: "application/pdf",
      sizeBytes: 0,
      contentSha256: "",
      folderPath: "Vehicles",
      textHint: "Company vehicle 2EX6YY registration certificate",
    }, "vehicle-2ex6yy"),
    item({
      sourceType: "google_drive_file",
      sourceAccount: "pat.z@orosvc.com",
      externalId: "drive-vehicle-1fl4id",
      filename: "1FL4ID-rego.pdf",
      mimeType: "application/pdf",
      sizeBytes: 0,
      contentSha256: "",
      folderPath: "Vehicles",
      textHint: "Company vehicle 1FL4ID registration certificate",
    }, "vehicle-1fl4id"),
    item({
      sourceType: "google_drive_file",
      sourceAccount: "pat.z@orosvc.com",
      externalId: "drive-certiv",
      filename: "BSBESB407-assessment.pdf",
      mimeType: "application/pdf",
      sizeBytes: 0,
      contentSha256: "",
      folderPath: "Cert IV",
      textHint: "Cert IV unit BSBESB407 assessment workbook",
    }, "certiv-bsbesb407"),
    item({
      sourceType: "google_drive_file",
      sourceAccount: "pat.z@orosvc.com",
      externalId: "drive-bpc",
      filename: "BPC-domestic-builder-exam-notes.pdf",
      mimeType: "application/pdf",
      sizeBytes: 0,
      contentSha256: "",
      folderPath: "BPC",
      textHint: "BPC Domestic Builder exam notes",
    }, "bpc-exam"),
    item({
      sourceType: "gmail_attachment",
      sourceAccount: "info.emoro@orosvc.com",
      externalId: "msg-quote/att-1",
      filename: "EMB-1001-quote.pdf",
      mimeType: "application/pdf",
      sizeBytes: 0,
      contentSha256: "",
      subject: "Quote EMB-1001",
      snippet: "Please find the quote for work order EMB-1001",
    }, "job-quote-emb-1001"),
    item({
      sourceType: "google_drive_file",
      sourceAccount: "pat.z@orosvc.com",
      externalId: "drive-ambiguous",
      filename: "scan-2026-12-26.pdf",
      mimeType: "application/pdf",
      sizeBytes: 0,
      contentSha256: "",
      folderPath: "Unsorted",
      textHint: "Unlabelled scan with no owner",
    }, "ambiguous-scan"),
  ];
}
