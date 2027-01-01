import { createHash } from "node:crypto";
import { publicDbSelection } from "@/lib/jobs/connection";

type Target = "working" | "legacy" | "unknown" | "missing" | "invalid";
type Pins = Readonly<{ working: string; legacy: string }>;
const pins: Pins = {
  working: "67a0ae5c68d8f0a38870fa9a173c2201b09b877f48f1b1708dd11a6b518de03d",
  legacy: "db03109b79196c36aef41d43714867fd37857fea08954648eb49ed0b88b8bae1",
};

export type TargetEvidence = {
  target: Target;
  pooler: boolean;
  expectedDatabase: boolean;
  expectedOwnerRole: boolean;
};

function empty(target: Target): TargetEvidence {
  return { target, pooler: false, expectedDatabase: false, expectedOwnerRole: false };
}

/**
 * Report only a fixed classification and comparisons. Never return or log
 * the URL, host, role, password, query parameters, or parsing errors.
 * This is a configuration fingerprint, not an authenticated DB connection.
 */
export function classifyDatabaseTarget(raw: string | undefined, expected: Pins = pins): TargetEvidence {
  if (!raw?.trim()) return empty("missing");
  try {
    const url = new URL(raw.trim());
    if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || !url.username || (url.port && url.port !== "5432") || url.hash) return empty("invalid");
    // node-postgres also understands query-string connection overrides.
    // Do not attest a URL that could override the parsed destination.
    if ([...url.searchParams.keys()].some(key => !["sslmode", "channel_binding", "connect_timeout"].includes(key))) return empty("invalid");
    const host = url.hostname.toLowerCase();
    const pooler = /^[a-z0-9-]+-pooler\./.test(host);
    const direct = pooler ? host.replace(/-pooler\.(?=[a-z0-9])/,".") : host;
    const digest = createHash("sha256").update(direct).digest("hex");
    const target = digest === expected.working ? "working" : digest === expected.legacy ? "legacy" : "unknown";
    return {
      target,
      pooler,
      expectedDatabase: decodeURIComponent(url.pathname) === "/neondb",
      expectedOwnerRole: decodeURIComponent(url.username) === "neondb_owner",
    };
  } catch {
    return empty("invalid");
  }
}

export function runtimeDatabaseTargetEvidence(env: Readonly<Record<string,string|undefined>> = process.env) {
  const selected = publicDbSelection(env);
  return {
    ok: true as const,
    configuredTargetsOnly: true as const,
    connected: false as const,
    publicMode: selected.mode,
    staff: classifyDatabaseTarget(selected.urls.staff),
    contacts: classifyDatabaseTarget(selected.urls.contacts),
    enquiry: classifyDatabaseTarget(selected.urls.enquiry),
    platform: classifyDatabaseTarget(env.PLATFORM_DATABASE_URL),
  };
}
