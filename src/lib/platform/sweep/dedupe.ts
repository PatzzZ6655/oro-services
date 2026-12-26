import type { SweepDedupeStatus, SweepRegisterRow } from "@/lib/platform/sweep/types";

export type SweepDedupeInput = {
  sourceKey: string;
  contentSha256: string;
  businessKey: string;
};

/**
 * Three-key deduplication.
 * Same source_key or same content_sha256 is an exact duplicate.
 * Same business_key with a different content_sha256 is a candidate new version and never overwrites the original.
 */
export function classifyDedupe(item: SweepDedupeInput, register: readonly SweepRegisterRow[]): SweepDedupeStatus {
  const sourceKey = item.sourceKey.trim();
  const contentSha256 = item.contentSha256.trim().toLowerCase();
  const businessKey = item.businessKey.trim();

  for (const row of register) {
    if (sourceKey && row.sourceKey === sourceKey) return "exact_duplicate";
    if (contentSha256 && row.contentSha256.trim().toLowerCase() === contentSha256) return "exact_duplicate";
  }

  for (const row of register) {
    if (businessKey && row.businessKey === businessKey && row.contentSha256.trim().toLowerCase() !== contentSha256) {
      return "candidate_new_version";
    }
  }

  return "new";
}

export function applyDedupe<T extends SweepDedupeInput>(
  items: readonly T[],
  existing: readonly SweepRegisterRow[] = [],
): Array<T & { dedupeStatus: SweepDedupeStatus }> {
  const register: SweepRegisterRow[] = existing.map((row) => ({ ...row }));
  return items.map((item) => {
    const dedupeStatus = classifyDedupe(item, register);
    if (dedupeStatus === "new" || dedupeStatus === "candidate_new_version") {
      register.push({
        sourceKey: item.sourceKey,
        contentSha256: item.contentSha256,
        businessKey: item.businessKey,
      });
    }
    return { ...item, dedupeStatus };
  });
}
