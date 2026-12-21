import { lookupScannedClients, matchAgencyClients, type AgencyClient, type ClientLookup, type ClientScan } from "@/lib/jobs-app/client-match";
import { isBusiness, type Business } from "@/lib/jobs-app/types";

const notionVersion = "2025-09-03";

export const clientSources: Record<Business, string> = {
  emoro: "897728e3-ee66-4be3-89ae-740d896d6b77",
  emporo: "64c91037-f9ca-8297-a3a2-87bc134c5bda",
};

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function plainText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const row = value as { title?: { plain_text?: string }[]; rich_text?: { plain_text?: string }[] };
  const parts = row.title ?? row.rich_text ?? [];
  return parts
    .map((part) => (typeof part.plain_text === "string" ? part.plain_text : ""))
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

function emailOf(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const email = (value as { email?: unknown }).email;
  return typeof email === "string" ? email.trim() : "";
}

function phoneOf(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const phone = (value as { phone_number?: unknown }).phone_number;
  return typeof phone === "string" ? phone.trim() : "";
}

/** Lowercase Customer Email to the Customer title. The first title wins. */
export function customerEmailTitlesFromPages(results: readonly unknown[]): Record<string, string> {
  const titles: Record<string, string> = {};
  for (const item of results) {
    if (!item || typeof item !== "object") continue;
    const properties = (item as { properties?: Record<string, unknown> }).properties ?? {};
    const email = emailOf(properties.Email).toLowerCase();
    const name = plainText(properties.Customer);
    if (!email || !name || titles[email]) continue;
    titles[email] = name;
  }
  return titles;
}

function clientsFromNotion(payload: unknown): AgencyClient[] {
  const results = payload && typeof payload === "object" && Array.isArray((payload as { results?: unknown }).results)
    ? (payload as { results: unknown[] }).results
    : [];
  const clients: AgencyClient[] = [];
  for (const item of results) {
    if (!item || typeof item !== "object") continue;
    const page = item as { id?: unknown; properties?: Record<string, unknown> };
    const id = typeof page.id === "string" ? page.id.replace(/-/g, "") : "";
    const properties = page.properties ?? {};
    const name = plainText(properties.Customer);
    if (!id || !name) continue;
    clients.push({
      id,
      name,
      company: plainText(properties.Company),
      address: plainText(properties.Address),
      email: emailOf(properties.Email),
      phone: phoneOf(properties.Phone),
    });
  }
  return clients;
}

function scanFrom(agency: string, hint: string, scan?: Partial<ClientScan>): ClientScan {
  return {
    name: scan?.name ?? "",
    agency: scan?.agency ?? agency,
    email: scan?.email ?? "",
    phone: scan?.phone ?? "",
    hint: scan?.hint ?? hint,
  };
}

export async function findAgencyClients(
  business: string,
  agency: string,
  hint: string,
  fetchImpl?: FetchLike,
  scan?: Partial<ClientScan>,
): Promise<ClientLookup> {
  const empty: ClientLookup = { status: "none", pick: null, suggestions: [] };
  const details = scanFrom(agency, hint, scan);
  const hasDetail = Boolean(details.name.trim() || details.agency.trim() || details.phone.trim() || details.email.includes("@"));
  if (!isBusiness(business) || !hasDetail) return empty;
  const { neonPrimaryOn } = await import("@/lib/platform/cutover/flags");
  if (neonPrimaryOn()) {
    const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
    const opened = await openBillingQuery().catch(() => null);
    const rows = opened
      ? await opened.query<{ notion_id: string; name: string | null; company: string | null; email: string | null; phone: string | null; office_address: string | null }>(
        `SELECT notion_id, name, company, email, phone, office_address FROM platform.contacts WHERE business = $1 AND role = 'customer'`,
        [business],
      ).catch(() => null)
      : [];
    const customerRows = rows ?? (opened
      ? await opened.query<{ notion_id: string; name: string | null; company: string | null; email: string | null; phone: string | null; office_address: string | null }>(
        `SELECT notion_id, name, company, email, phone, '' AS office_address FROM platform.contacts WHERE business = $1 AND role = 'customer'`,
        [business],
      ).catch(() => [])
      : []);
    return lookupScannedClients(details, customerRows.map((row) => ({
      id: row.notion_id.replace(/-/g, ""),
      name: row.name ?? "",
      company: row.company ?? "",
      address: row.office_address ?? "",
      email: row.email ?? "",
      phone: row.phone ?? "",
    })));
  }
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!token) return empty;
  const call = fetchImpl ?? globalThis.fetch;
  const needle = (details.agency || details.name).trim().slice(0, 40);
  try {
    const response = await call(`https://api.notion.com/v1/data_sources/${clientSources[business]}/query`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        "notion-version": notionVersion,
      },
      body: JSON.stringify({
        page_size: 100,
        ...(needle ? { filter: { property: "Customer", title: { contains: needle } } } : {}),
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return empty;
    const payload = (await response.json().catch(() => null)) as unknown;
    const clients = clientsFromNotion(payload);
    if (details.name || details.email || details.phone || !details.agency.trim()) return lookupScannedClients(details, clients);
    const agencyMatch = matchAgencyClients(details.agency, details.hint, clients);
    if (agencyMatch.pick) return { status: "one", pick: agencyMatch.pick, suggestions: agencyMatch.suggestions };
    if (agencyMatch.suggestions.length > 0) return { status: "several", pick: null, suggestions: agencyMatch.suggestions };
    return { status: "none", pick: null, suggestions: clients };
  } catch {
    return empty;
  }
}

/** Customer titles keyed by lowercase email. A failed read returns an empty map. */
export async function loadCustomerEmailTitles(business: string, fetchImpl?: FetchLike): Promise<Record<string, string>> {
  if (!isBusiness(business)) return {};
  const { neonOnlyOn, neonPrimaryOn } = await import("@/lib/platform/cutover/flags");
  if (neonPrimaryOn() || neonOnlyOn()) {
    const { openBillingQuery } = await import("@/lib/platform/billing/quote-store");
    const opened = await openBillingQuery().catch(() => null);
    const rows = opened
      ? await opened.query<{ email: string | null; name: string | null }>(
        `SELECT email, name FROM platform.contacts WHERE business = $1 AND role = 'customer'`,
        [business],
      ).catch(() => [])
      : [];
    const titles: Record<string, string> = {};
    for (const row of rows) {
      const email = (row.email ?? "").trim().toLowerCase();
      if (email && row.name && !titles[email]) titles[email] = row.name;
    }
    return titles;
  }
  const token = process.env.NOTION_TOKEN?.trim() ?? "";
  if (!token) return {};
  const call = fetchImpl ?? globalThis.fetch;
  const titles: Record<string, string> = {};
  let cursor = "";
  try {
    for (let page = 0; page < 20; page += 1) {
      const body: Record<string, unknown> = { page_size: 100 };
      if (cursor) body.start_cursor = cursor;
      const response = await call(`https://api.notion.com/v1/data_sources/${clientSources[business]}/query`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
          "notion-version": notionVersion,
        },
        body: JSON.stringify(body),
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) break;
      const payload = (await response.json().catch(() => null)) as { results?: unknown[]; has_more?: boolean; next_cursor?: string | null } | null;
      for (const [email, name] of Object.entries(customerEmailTitlesFromPages(payload?.results ?? []))) {
        if (!titles[email]) titles[email] = name;
      }
      if (payload?.has_more !== true || !payload.next_cursor) break;
      cursor = payload.next_cursor;
    }
  } catch {
    return titles;
  }
  return titles;
}
