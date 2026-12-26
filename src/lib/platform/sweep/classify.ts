import { applyDedupe } from "@/lib/platform/sweep/dedupe";
import { containsRawIdentifier, redactSensitiveText } from "@/lib/platform/sweep/redact";
import { businessKeyFor, routeSweepDocument, sourceKeyFor } from "@/lib/platform/sweep/router";
import type {
  SweepClassifiedItem,
  SweepCounts,
  SweepRegisterRow,
  SweepSourceItem,
} from "@/lib/platform/sweep/types";

function provenance(item: SweepSourceItem): string {
  const source = item.sourceType === "gmail_attachment" ? "Gmail" : "Google Drive";
  return `${source} · ${item.sourceAccount} · ${item.externalId}`;
}

export function classifySweepItems(
  items: readonly SweepSourceItem[],
  existing: readonly SweepRegisterRow[] = [],
): SweepClassifiedItem[] {
  const prepared = items.map((item) => {
    const route = routeSweepDocument({
      filename: item.filename,
      mimeType: item.mimeType,
      sourceAccount: item.sourceAccount,
      subject: item.subject,
      snippet: item.snippet,
      folderPath: item.folderPath,
      from: item.from,
      textHint: item.textHint,
    });
    const evidenceSummary = redactSensitiveText(route.evidenceSummary);
    if (containsRawIdentifier(evidenceSummary)) {
      throw new Error("Sweep evidence summary leaked a raw identifier.");
    }
    return {
      sourceKey: sourceKeyFor(item.sourceAccount, item.sourceType, item.externalId),
      sourceType: item.sourceType,
      sourceAccount: item.sourceAccount,
      externalId: item.externalId,
      filename: item.filename,
      mimeType: item.mimeType,
      sizeBytes: item.sizeBytes,
      contentSha256: item.contentSha256,
      businessKey: businessKeyFor(route),
      suggestedDestination: route.suggestedDestination,
      suggestedFolderPath: route.suggestedFolderPath,
      confidence: route.confidence,
      sensitiveRequiresManual: route.sensitiveRequiresManual,
      evidenceSummary,
      status: "suggested" as const,
      sourceProvenance: provenance(item),
    };
  });

  return applyDedupe(prepared, existing).map((item) => ({
    ...item,
    status: item.dedupeStatus === "exact_duplicate" ? "duplicate" : "suggested",
  }));
}

export function countSweepItems(items: readonly SweepClassifiedItem[]): SweepCounts {
  return {
    total: items.length,
    suggested: items.filter((item) => item.status === "suggested").length,
    exactDuplicate: items.filter((item) => item.dedupeStatus === "exact_duplicate").length,
    candidateNewVersion: items.filter((item) => item.dedupeStatus === "candidate_new_version").length,
    sensitive: items.filter((item) => item.sensitiveRequiresManual).length,
    manualReview: items.filter((item) => item.suggestedDestination === "manual_review").length,
    boxPersonal: items.filter((item) => item.suggestedDestination === "box_personal").length,
    dropboxEmoro: items.filter((item) => item.suggestedDestination === "dropbox_emoro").length,
    dropboxEmporo: items.filter((item) => item.suggestedDestination === "dropbox_emporo").length,
    onedriveStudy: items.filter((item) => item.suggestedDestination === "onedrive_study").length,
    platformJob: items.filter((item) => item.suggestedDestination === "platform_job").length,
  };
}
