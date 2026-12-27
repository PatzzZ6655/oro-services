import type { A9RevisionBoundExport } from "@/lib/platform/invoices/a9-revision-bound-export";

const A9_ARTIFACT_BRAND = Symbol.for("oro.a9.revision-bound-export");
const issuedArtifacts = new WeakSet<object>();
const issuedTokens = new Map<string, A9RevisionBoundExport>();

export type A9TrustedRevisionBoundExport = A9RevisionBoundExport & {
  readonly artifactToken: string;
};

export function issueA9TrustedRevisionBoundExport(
  artifact: A9RevisionBoundExport,
  provenance: "live_export" | "test_fixture" = artifact.artifactProvenance,
): A9TrustedRevisionBoundExport {
  if (provenance !== "live_export" && provenance !== "test_fixture") {
    throw new Error("A9 artifact provenance is required.");
  }
  const artifactToken = crypto.randomUUID();
  const trusted = { ...artifact, artifactProvenance: provenance, artifactToken } as A9TrustedRevisionBoundExport;
  Object.defineProperty(trusted, A9_ARTIFACT_BRAND, { value: true, enumerable: false });
  Object.defineProperty(trusted, "artifactProvenance", { value: provenance, enumerable: true, writable: false });
  issuedArtifacts.add(trusted);
  issuedTokens.set(artifactToken, trusted);
  return trusted;
}

export function isA9TrustedRevisionBoundExport(value: unknown): value is A9TrustedRevisionBoundExport {
  if (!value || typeof value !== "object") return false;
  if (!issuedArtifacts.has(value)) return false;
  const token = (value as A9TrustedRevisionBoundExport).artifactToken;
  return typeof token === "string" && issuedTokens.get(token) === value;
}

export function readA9TrustedRevisionBoundExport(token: string): A9TrustedRevisionBoundExport | null {
  const found = issuedTokens.get(token.trim());
  return found && isA9TrustedRevisionBoundExport(found) ? found : null;
}
