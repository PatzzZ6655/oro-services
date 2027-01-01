const aliasedSslMode = /([?&])sslmode=(?:prefer|require|verify-ca)(?=&|#|$)/gi;

// pg currently treats prefer, require, and verify-ca as verify-full, and warns
// unless the connection string says verify-full. Keep that check; do not loosen it.
export function databaseConnectionString(connectionString: string): string {
  return connectionString.replace(aliasedSslMode, "$1sslmode=verify-full");
}


/** Default remains the existing connector until the entire explicit cutover is ready. */
export type PublicDbScope = "staff" | "contacts" | "enquiry";
export const publicDbRoleNames = {
  staff: "oro_staff_runtime",
  contacts: "oro_contacts_runtime",
  enquiry: "oro_enquiry_runtime",
} as const;
type Env = Readonly<Record<string, string | undefined>>;
type Mode = "legacy" | "isolated" | "invalid";
export type PublicDbSelection = { mode: Mode; urls: Record<PublicDbScope, string | undefined> };
const emptyUrls = () => ({staff: undefined, contacts: undefined, enquiry: undefined});
const scopedVars = {staff:"ORO_STAFF_DATABASE_URL", contacts:"ORO_CONTACTS_DATABASE_URL", enquiry:"ORO_ENQUIRY_DATABASE_URL"} as const;
const scopes = ["staff", "contacts", "enquiry"] as const;

function safeTarget(raw: string | undefined): {key:string; role:string; url:string} | null {
  if (!raw?.trim()) return null;
  try {
    const url = new URL(raw.trim());
    if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || !url.username || !url.password || (url.port && url.port !== "5432") || url.hash) return null;
    const keys = [...url.searchParams.keys()];
    if (new Set(keys).size !== keys.length || keys.some(key => !["sslmode","channel_binding","connect_timeout"].includes(key))) return null;
    const ssl = url.searchParams.get("sslmode");
    if (ssl !== null && !["require","verify-ca","verify-full","prefer"].includes(ssl)) return null;
    const cb = url.searchParams.get("channel_binding");
    const timeout = url.searchParams.get("connect_timeout");
    if (cb !== null && !["require","prefer","disable"].includes(cb)) return null;
    if (timeout !== null && !/^[1-9][0-9]{0,2}$/.test(timeout)) return null;
    const database = decodeURIComponent(url.pathname);
    if (!/^\/[A-Za-z0-9_-]+$/.test(database)) return null;
    // Normalize Neon pooler vs direct DNS, not arbitrary alternate hosts.
    const originalHost = url.hostname.toLowerCase();
    const host = /^[a-z0-9-]+-pooler\./.test(originalHost) ? originalHost.replace(/-pooler\./,".") : originalHost;
    url.searchParams.set("sslmode", "verify-full");
    return {key:host+database, role:decodeURIComponent(url.username), url:url.href};
  } catch { return null; }
}

export function publicDbSelection(env:Env = process.env): PublicDbSelection {
  const mode = env.ORO_PUBLIC_DATABASE_ISOLATED?.trim().toLowerCase();
  if (!mode || mode === "false") {
    const url = env.DATABASE_URL?.trim() || undefined;
    return {mode:"legacy", urls:{staff:url,contacts:url,enquiry:url}};
  }
  if (mode !== "true") return {mode:"invalid",urls:emptyUrls()};
  const platform = safeTarget(env.PLATFORM_DATABASE_URL);
  if (!platform) return {mode:"invalid",urls:emptyUrls()};
  const urls: Record<PublicDbScope,string|undefined> = emptyUrls();
  for (const scope of scopes) {
    const selected = safeTarget(env[scopedVars[scope]]);
    if (!selected || selected.key !== platform.key || selected.role !== publicDbRoleNames[scope]) return {mode:"invalid",urls:emptyUrls()};
    urls[scope] = selected.url;
  }
  return {mode:"isolated",urls};
}

export function publicRuntimeDatabaseUrl(scope:PublicDbScope, env:Env = process.env): string | undefined {
  return publicDbSelection(env).urls[scope];
}
