import { normalizePhone } from "@/lib/jobs-app/phones";
import { contactsClientId, contactsClientSecret } from "@/lib/platform/contacts/google-auth";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const CONNECTIONS_URL = "https://people.googleapis.com/v1/people/me/connections?personFields=metadata&pageSize=1&sources=READ_SOURCE_TYPE_CONTACT";

type FetchLike = typeof fetch;

function assertPeopleRead(url: string, method: string): void {
  if (method !== "GET") throw new Error("Google Contacts writes are not allowed.");
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Google Contacts writes are not allowed.");
  }
  if (parsed.origin !== "https://people.googleapis.com") throw new Error("Google Contacts writes are not allowed.");
  const path = parsed.pathname;
  const connections = path === "/v1/people/me/connections";
  const search = path === "/v1/people:searchContacts";
  const groupList = path === "/v1/contactGroups";
  const groupGet = /^\/v1\/contactGroups\/[^/]+$/.test(path);
  if (!connections && !search && !groupList && !groupGet) throw new Error("Google Contacts writes are not allowed.");
}

export async function peopleAccessToken(refreshToken: string, fetchImpl: FetchLike): Promise<string> {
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
  const token = await peopleAccessToken(refreshToken, fetchImpl);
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

export type GoogleContactKeys = { phones: string[]; emails: string[] };

export function contactKeysFromConnections(body: unknown): { people: GoogleContactKeys[]; nextPageToken: string } {
  const record = body && typeof body === "object" ? body as { connections?: unknown; nextPageToken?: unknown } : {};
  const people: GoogleContactKeys[] = [];
  for (const person of Array.isArray(record.connections) ? record.connections : []) {
    if (!person || typeof person !== "object") continue;
    const phones = personPhones(person as { phoneNumbers?: { value?: unknown; canonicalForm?: unknown }[] });
    const emails: string[] = [];
    const addresses = (person as { emailAddresses?: { value?: unknown }[] }).emailAddresses ?? [];
    for (const email of addresses) {
      if (typeof email?.value === "string" && email.value.includes("@")) emails.push(email.value.trim());
    }
    if (phones.length > 0 || emails.length > 0) people.push({ phones, emails });
  }
  return { people, nextPageToken: typeof record.nextPageToken === "string" ? record.nextPageToken : "" };
}

/** One paged read of the account. Nothing is created or changed. */
export async function listGoogleContactKeys(accessToken: string, fetchImpl: FetchLike): Promise<{ readable: boolean; people: GoogleContactKeys[] }> {
  const people: GoogleContactKeys[] = [];
  let page = "";
  for (let index = 0; index < 50; index += 1) {
    const url = new URL("https://people.googleapis.com/v1/people/me/connections");
    url.searchParams.set("personFields", "phoneNumbers,emailAddresses");
    url.searchParams.set("pageSize", "1000");
    url.searchParams.set("sources", "READ_SOURCE_TYPE_CONTACT");
    if (page) url.searchParams.set("pageToken", page);
    const response = await peopleGet(url.toString(), accessToken, fetchImpl);
    if (response.status === 401 || response.status === 403) return { readable: false, people: [] };
    if (!response.ok) throw new Error("Google Contacts could not be read.");
    const parsed = contactKeysFromConnections(await response.json());
    people.push(...parsed.people);
    page = parsed.nextPageToken;
    if (!page) break;
  }
  return { readable: true, people };
}

export type PeopleSearchRead = { readable: boolean; phones: string[]; emails: string[] };

/** Read-only search. A 401 or 403 means this token cannot read contacts. Nothing is written. */
export async function searchContactsRead(refreshToken: string, query: string, fetchImpl: FetchLike = fetch): Promise<PeopleSearchRead> {
  const needle = query.trim();
  if (!needle) return { readable: true, phones: [], emails: [] };
  const token = await peopleAccessToken(refreshToken, fetchImpl);
  const url = `https://people.googleapis.com/v1/people:searchContacts?query=${encodeURIComponent(needle)}&readMask=names,phoneNumbers,emailAddresses&pageSize=5`;
  const response = await peopleGet(url, token, fetchImpl);
  if (response.status === 401 || response.status === 403) return { readable: false, phones: [], emails: [] };
  if (response.status === 400) return { readable: true, phones: [], emails: [] };
  if (!response.ok) throw new Error("Google Contacts could not be read.");
  const json = (await response.json()) as { results?: { person?: { phoneNumbers?: { value?: unknown; canonicalForm?: unknown }[]; emailAddresses?: { value?: unknown }[] } }[] };
  const phones: string[] = [];
  const emails: string[] = [];
  for (const result of json.results ?? []) {
    phones.push(...personPhones(result.person ?? {}));
    for (const email of result.person?.emailAddresses ?? []) {
      if (typeof email.value === "string" && email.value.includes("@")) emails.push(email.value.trim());
    }
  }
  return { readable: true, phones, emails };
}

/** Read-only phone search. Names of matches are returned. Phone numbers are not. */
export async function findGoogleContactByPhone(refreshToken: string, phone: string, fetchImpl: FetchLike = fetch): Promise<PhoneFind> {
  const needle = normalizePhone(phone);
  if (!needle) return { ready: true, matches: 0, names: [] };
  const token = await peopleAccessToken(refreshToken, fetchImpl);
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

export type UserContactGroup = {
  resourceName: string;
  name: string;
  formattedName: string;
  memberCount: number;
};

const groupFields = "name,formattedName,groupType,memberCount";

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Keep user-created labels. System groups such as myContacts are left out. */
export function userContactGroups(rows: readonly unknown[]): UserContactGroup[] {
  const groups: UserContactGroup[] = [];
  for (const item of rows) {
    if (!item || typeof item !== "object") continue;
    const row = item as { resourceName?: unknown; name?: unknown; formattedName?: unknown; groupType?: unknown; memberCount?: unknown };
    if (row.groupType !== "USER_CONTACT_GROUP") continue;
    const resourceName = textOf(row.resourceName);
    const name = textOf(row.name);
    if (!resourceName || !name) continue;
    const formattedName = textOf(row.formattedName) || name;
    const memberCount = typeof row.memberCount === "number" && Number.isFinite(row.memberCount) ? row.memberCount : 0;
    groups.push({ resourceName, name, formattedName, memberCount });
  }
  return groups;
}

/** Read-only contactGroups.list. Nothing is created or changed. */
export async function listUserContactGroups(refreshToken: string, fetchImpl: FetchLike = fetch): Promise<UserContactGroup[]> {
  const token = await peopleAccessToken(refreshToken, fetchImpl);
  const groups: UserContactGroup[] = [];
  let page = "";
  do {
    const url = new URL("https://people.googleapis.com/v1/contactGroups");
    url.searchParams.set("pageSize", "200");
    url.searchParams.set("groupFields", groupFields);
    if (page) url.searchParams.set("pageToken", page);
    const response = await peopleGet(url.toString(), token, fetchImpl);
    if (!response.ok) {
      console.error("contact groups list failed", response.status);
      throw new Error("Google Contacts could not be read.");
    }
    const json = (await response.json()) as { contactGroups?: unknown[]; nextPageToken?: unknown };
    groups.push(...userContactGroups(json.contactGroups ?? []));
    page = textOf(json.nextPageToken);
  } while (page);
  return groups;
}

/** Read-only contactGroups.get. System groups are not returned. */
export async function readUserContactGroup(refreshToken: string, resourceName: string, fetchImpl: FetchLike = fetch): Promise<UserContactGroup | null> {
  const id = resourceName.trim().replace(/^contactGroups\//, "");
  if (!id || id.includes("/") || id.includes(":") || id.includes("?")) throw new Error("Google Contacts writes are not allowed.");
  const token = await peopleAccessToken(refreshToken, fetchImpl);
  const url = `https://people.googleapis.com/v1/contactGroups/${encodeURIComponent(id)}?groupFields=${groupFields}`;
  const response = await peopleGet(url, token, fetchImpl);
  if (response.status === 404) return null;
  if (!response.ok) {
    console.error("contact group read failed", response.status);
    throw new Error("Google Contacts could not be read.");
  }
  const json = (await response.json()) as unknown;
  return userContactGroups([json])[0] ?? null;
}
