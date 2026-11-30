import { normalizePhone } from "@/lib/jobs-app/phones";
import { contactsClientId, contactsClientSecret } from "@/lib/platform/contacts/google-auth";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const CONNECTIONS_URL = "https://people.googleapis.com/v1/people/me/connections?personFields=metadata&pageSize=1&sources=READ_SOURCE_TYPE_CONTACT";

type FetchLike = typeof fetch;

function assertPeopleRead(url: string, method: string): void {
  if (method !== "GET") throw new Error("Google Contacts writes are not allowed.");
  const allowed = url.startsWith("https://people.googleapis.com/v1/people/me/connections?") || url.startsWith("https://people.googleapis.com/v1/people:searchContacts?");
  if (!allowed) throw new Error("Google Contacts writes are not allowed.");
}

async function accessToken(refreshToken: string, fetchImpl: FetchLike): Promise<string> {
  const body = new URLSearchParams({
    client_id: contactsClientId(),
    client_secret: contactsClientSecret(),
    refresh_token: refreshToken,
    grant_type: "refresh_token",
  });
  const response = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body,
    cache: "no-store",
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status !== 200) {
    console.error("contacts access token failed", response.status);
    throw new Error("Google Contacts could not be read.");
  }
  const json = (await response.json()) as { access_token?: unknown };
  if (typeof json.access_token !== "string" || !json.access_token) throw new Error("Google Contacts could not be read.");
  return json.access_token;
}

async function peopleGet(url: string, token: string, fetchImpl: FetchLike): Promise<Response> {
  assertPeopleRead(url, "GET");
  return fetchImpl(url, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    cache: "no-store",
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
  });
}

/** Read-only count. Nothing is created or changed. */
export async function countGoogleContacts(refreshToken: string, fetchImpl: FetchLike = fetch): Promise<number> {
  const token = await accessToken(refreshToken, fetchImpl);
  const response = await peopleGet(CONNECTIONS_URL, token, fetchImpl);
  if (!response.ok) {
    console.error("contacts count failed", response.status);
    throw new Error("Google Contacts could not be read.");
  }
  const json = (await response.json()) as { totalPeople?: unknown; totalItems?: unknown };
  const count = typeof json.totalPeople === "number" ? json.totalPeople : json.totalItems;
  if (typeof count !== "number" || !Number.isFinite(count)) throw new Error("Google Contacts could not be read.");
  return count;
}

export type PhoneFind = { ready: boolean; matches: number; names: string[] };

function personName(person: { names?: { displayName?: unknown; givenName?: unknown; familyName?: unknown }[] }): string {
  const name = person.names?.[0];
  if (!name) return "";
  if (typeof name.displayName === "string" && name.displayName.trim()) return name.displayName.trim();
  return [name.givenName, name.familyName].filter((part) => typeof part === "string" && part.trim()).join(" ");
}

function personPhones(person: { phoneNumbers?: { value?: unknown; canonicalForm?: unknown }[] }): string[] {
  const phones: string[] = [];
  for (const phone of person.phoneNumbers ?? []) {
    if (typeof phone.canonicalForm === "string") phones.push(phone.canonicalForm);
    if (typeof phone.value === "string") phones.push(phone.value);
  }
  return phones;
}

/** Read-only phone search. Names of matches are returned. Phone numbers are not. */
export async function findGoogleContactByPhone(refreshToken: string, phone: string, fetchImpl: FetchLike = fetch): Promise<PhoneFind> {
  const needle = normalizePhone(phone);
  if (!needle) return { ready: true, matches: 0, names: [] };
  const token = await accessToken(refreshToken, fetchImpl);
  const url = `https://people.googleapis.com/v1/people:searchContacts?query=${encodeURIComponent(needle)}&readMask=names,phoneNumbers&pageSize=5`;
  const response = await peopleGet(url, token, fetchImpl);
  if (response.status === 400) return { ready: false, matches: 0, names: [] };
  if (!response.ok) {
    console.error("contacts search failed", response.status);
    throw new Error("Google Contacts could not be read.");
  }
  const json = (await response.json()) as { results?: { person?: { names?: { displayName?: unknown; givenName?: unknown; familyName?: unknown }[]; phoneNumbers?: { value?: unknown; canonicalForm?: unknown }[] } }[] };
  const names: string[] = [];
  for (const result of json.results ?? []) {
    const person = result.person;
    if (!person) continue;
    const matched = personPhones(person).some((value) => normalizePhone(value) === needle);
    if (!matched) continue;
    const name = personName(person);
    if (name) names.push(name);
    else names.push("Unnamed contact");
  }
  return { ready: true, matches: names.length, names };
}
