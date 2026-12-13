/** A stored address, or a signal to read Google because the row has none. */
export function accountFromStoredEmail(email: string | null | undefined): string | "missing" | "lookup" {
  if (email == null) return "missing";
  const usable = usableAccountEmail(email);
  return usable || "lookup";
}

/** People API people/me, or the OAuth userinfo payload. An address that is not an email is ignored. */
export function emailFromGoogleAccount(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const record = body as { email?: unknown; emailAddresses?: { value?: unknown }[] };
  const direct = usableAccountEmail(typeof record.email === "string" ? record.email : "");
  if (direct) return direct;
  for (const item of record.emailAddresses ?? []) {
    const email = usableAccountEmail(typeof item?.value === "string" ? item.value : "");
    if (email) return email;
  }
  return "";
}

function usableAccountEmail(value: string): string {
  const email = value.trim();
  if (!email || email.length > 200 || /\s/.test(email)) return "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "";
  return email;
}
