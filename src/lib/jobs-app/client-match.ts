import { matchScannedCustomer, type CustomerRecord } from "@/lib/platform/native-job/plan";

export type AgencyClient = {
  id: string;
  name: string;
  company: string;
  address: string;
  email?: string;
  phone?: string;
};

export type ClientLookup = {
  status: "none" | "one" | "several";
  pick: AgencyClient | null;
  suggestions: AgencyClient[];
};

export type ClientScan = {
  name: string;
  agency: string;
  email: string;
  phone: string;
  hint: string;
};

const ignored = new Set(["pty", "ltd", "limited", "group", "the", "and", "real", "estate", "agency"]);
const streetWords = new Set([
  "street",
  "st",
  "road",
  "rd",
  "avenue",
  "ave",
  "drive",
  "dr",
  "court",
  "ct",
  "place",
  "pl",
  "parade",
  "pde",
  "lane",
  "ln",
  "crescent",
  "cres",
  "boulevard",
  "blvd",
  "highway",
  "hwy",
  "vic",
  "nsw",
  "qld",
  "sa",
  "wa",
  "tas",
  "nt",
  "act",
  "australia",
  "aus",
]);

function plain(value: string): string {
  return value
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function words(value: string): string[] {
  return plain(value).split(" ").filter((word) => word.length > 1 && !ignored.has(word));
}

function placeWords(hint: string): string[] {
  return plain(hint)
    .split(" ")
    .filter((word) => word.length > 2 && !streetWords.has(word) && !/^\d+$/.test(word));
}

export function matchAgencyClients(
  agency: string,
  hint: string,
  clients: AgencyClient[],
): { pick: AgencyClient | null; suggestions: AgencyClient[] } {
  const wanted = words(agency);
  if (wanted.length === 0) return { pick: null, suggestions: [] };
  const phrase = wanted.join(" ");
  const scored = clients
    .map((client) => {
      const name = words(client.name).join(" ");
      const company = words(client.company).join(" ");
      const blob = `${name} ${company}`.trim();
      let score = 0;
      if (name === phrase || company === phrase) score = 100;
      else if (name.startsWith(`${phrase} `) || company.startsWith(`${phrase} `) || blob.includes(phrase)) score = 80;
      else if (wanted.every((word) => blob.includes(word))) score = 70;
      return { client, score };
    })
    .filter((row) => row.score > 0);
  if (scored.length === 0) return { pick: null, suggestions: [] };

  const places = placeWords(hint);
  let pool = scored;
  if (places.length > 0 && scored.length > 1) {
    const narrowed = scored.filter((row) => {
      const hay = plain(`${row.client.name} ${row.client.company} ${row.client.address}`);
      return places.some((place) => hay.includes(place));
    });
    if (narrowed.length > 0) pool = narrowed;
  }
  pool.sort((left, right) => right.score - left.score || left.client.name.localeCompare(right.client.name, "en-AU"));
  const top = pool[0]?.score ?? 0;
  const best = pool.filter((row) => row.score === top);
  const suggestions = pool.slice(0, 8).map((row) => row.client);
  const only = best.length === 1 ? best[0] : null;
  if (only && only.score >= 80) return { pick: only.client, suggestions };
  return { pick: null, suggestions };
}

function asCustomer(client: AgencyClient): CustomerRecord {
  return {
    id: client.id,
    name: client.name,
    phone: client.phone ?? "",
    email: client.email ?? "",
    company: client.company,
  };
}

function byName(clients: AgencyClient[]): AgencyClient[] {
  return [...clients].sort((left, right) => left.name.localeCompare(right.name, "en-AU"));
}

function narrowByHint(clients: AgencyClient[], hint: string): AgencyClient[] {
  const places = placeWords(hint);
  if (places.length === 0 || clients.length < 2) return clients;
  const narrowed = clients.filter((client) => {
    const hay = plain(`${client.name} ${client.company} ${client.address}`);
    return places.some((place) => hay.includes(place));
  });
  return narrowed.length > 0 ? narrowed : clients;
}

/** Match recognised customer details. One customer is selected. Several or none stay unselected. */
export function lookupScannedClients(scan: ClientScan, clients: AgencyClient[]): ClientLookup {
  const listed = byName(clients);
  const hasDetail = Boolean(scan.name.trim() || scan.agency.trim() || scan.phone.trim() || scan.email.includes("@"));
  if (!hasDetail) return { status: "none", pick: null, suggestions: listed };
  const match = matchScannedCustomer(listed.map(asCustomer), {
    customerId: "",
    pmName: scan.name,
    pmAgency: scan.agency,
    pmEmail: scan.email,
    pmPhone: scan.phone,
  });
  if (match.status === "matched") {
    const pick = listed.find((client) => client.id.replace(/-/g, "") === match.customer.id.replace(/-/g, "")) ?? null;
    return pick ? { status: "one", pick, suggestions: [pick] } : { status: "none", pick: null, suggestions: listed };
  }
  if (match.status === "ambiguous") {
    const candidates = match.customers
      .map((row) => listed.find((client) => client.id.replace(/-/g, "") === row.id.replace(/-/g, "")))
      .filter((client): client is AgencyClient => Boolean(client));
    const narrowed = narrowByHint(candidates, scan.hint);
    if (narrowed.length === 1 && narrowed[0]) return { status: "one", pick: narrowed[0], suggestions: narrowed };
    return { status: "several", pick: null, suggestions: byName(narrowed.length > 0 ? narrowed : candidates) };
  }
  return { status: "none", pick: null, suggestions: listed };
}

export function customerChoiceLabel(client: AgencyClient): string {
  return [client.name, client.email, client.phone].map((part) => part?.trim() ?? "").filter(Boolean).join(" · ");
}

export const addNewCustomerChoice = "add-new";
