const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);
const FORBIDDEN_QUERY_KEYS = [
  "host",
  "hostaddr",
  "service",
  "passfile",
  "sslrootcert",
  "sslcert",
  "sslkey",
  "target_session_attrs",
  "options",
  "dbname",
  "port",
];

export function assertLocalDatabaseUrl(databaseUrl: string): URL {
  const raw = databaseUrl.trim();
  if (!raw || raw.includes(",") || /hostaddr=/i.test(raw) || /(?:\?|&)host=/i.test(raw)) {
    throw new Error("local_postgres_required");
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("database_url_invalid");
  }
  if (parsed.hostname.includes(",") || !LOCAL_HOSTS.has(parsed.hostname)) {
    throw new Error("local_postgres_required");
  }
  for (const key of parsed.searchParams.keys()) {
    if (FORBIDDEN_QUERY_KEYS.includes(key.trim().toLowerCase())) {
      throw new Error("database_url_query_override_refused");
    }
  }
  if (parsed.hostname.includes("neon") || raw.toLowerCase().includes("br-dry-field-a79cq56f")) {
    throw new Error("live_or_remote_database_refused");
  }
  return parsed;
}

export function assertExactDatabaseIdentity(currentDatabase: string, expectedDb: string): void {
  if (!expectedDb.trim()) throw new Error("expected_db_required");
  if (currentDatabase !== expectedDb) throw new Error("database_name_mismatch");
}
