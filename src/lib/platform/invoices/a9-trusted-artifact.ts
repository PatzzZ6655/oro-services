import type { A9RevisionBoundExport } from "@/lib/platform/invoices/a9-revision-bound-export";

const A9_ARTIFACT_BRAND = Symbol.for("oro.a9.revision-bound-export");
const issuedArtifacts = new WeakSet<object>();
const issuedTokens = new Map<string, A9RevisionBoundExport>();

export type A9TrustedRevisionBoundExport = A9RevisionBoundExport & {
  readonly artifactToken: string;
};

export function issueA9TrustedRevisionBoundExport(artifact: A9RevisionBoundExport): A9TrustedRevisionBoundExport {
  const artifactToken = crypto.randomUUID();
  const trusted = { ...artifact, artifactToken } as A9TrustedRevisionBoundExport;
  Object.defineProperty(trusted, A9_ARTIFACT_BRAND, { value: true, enumerable: false });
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
