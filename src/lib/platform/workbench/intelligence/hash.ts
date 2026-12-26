import { canonicalJson, sha256Hex } from "@/lib/platform/quotes/online/hash";
import type { IntelligenceEvidenceRef } from "@/lib/platform/workbench/intelligence/types";

export function evidenceRefId(source: string, externalId: string): string {
  return `${source}:${externalId.trim()}`;
}

export function platformEvidenceId(jobId: string): string {
  return evidenceRefId("platform", jobId);
}

/** Deterministic SHA-256 of the sorted evidence set. Order of arrival does not change the hash. */
export function evidenceSnapshotHash(evidence: readonly IntelligenceEvidenceRef[]): string {
  const sorted = [...evidence]
    .map((item) => ({
      id: item.id,
      source: item.source,
      externalId: item.externalId,
      occurredAt: item.occurredAt,
      summary: item.summary,
      payloadHash: item.payloadHash,
    }))
    .sort((left, right) => left.id.localeCompare(right.id) || left.occurredAt.localeCompare(right.occurredAt));
  return sha256Hex(canonicalJson(sorted));
}
