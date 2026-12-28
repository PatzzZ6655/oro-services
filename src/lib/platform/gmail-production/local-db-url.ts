const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

export function assertLocalDatabaseUrl(databaseUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new Error("database_url_invalid");
  }
  if (!LOCAL_HOSTS.has(parsed.hostname)) throw new Error("local_postgres_required");
  if (parsed.hostname.includes("neon") || databaseUrl.toLowerCase().includes("br-dry-field-a79cq56f")) {
    throw new Error("live_or_remote_database_refused");
  }
  return parsed;
}
