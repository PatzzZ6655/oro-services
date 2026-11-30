import assert from "node:assert/strict";
import test from "node:test";
import { addressesMatch, canonicalAddress } from "@/lib/platform/contacts/address";
import { planContactUpsert, type DirectoryPerson } from "@/lib/platform/contacts/upsert";
import type { ContactJobInput } from "@/lib/platform/contacts/plan";

const forms = [
  "2/16 Simpsons Rd",
  "Unit 2/16 Simpsons Rd",
  "Unit 2, 16 Simpsons Rd",
  "U2/16 Simpsons Rd",
  "Unit2 16 Simpsons Rd",
  "Unit 2 16 Simpsons Rd",
  "Apt 2/16 Simpsons Rd",
  "Flat 2/16 Simpsons Rd",
  "Shop 2/16 Simpsons Rd",
  "Unit 2/16 Simpsons Road, Box Hill VIC 3128",
  "2 / 16 Simpsons Rd.",
];

test("unit spellings share one canonical street, and a house number is different", () => {
  for (const form of forms) {
    assert.equal(canonicalAddress(form), "2/16 simpsons road", form);
  }
  assert.equal(canonicalAddress("Unit1/16 Simpsons Rd"), "1/16 simpsons road");
  assert.equal(canonicalAddress("Uni 1/16 Simpsons Rd"), "1/16 simpsons road");
  assert.equal(canonicalAddress("Uni1/16 Simpsons Rd"), "1/16 simpsons road");
  assert.equal(canonicalAddress("Unit1 16 Simpsons Rd"), "1/16 simpsons road");
  assert.equal(canonicalAddress("Uni 1 16 Simpsons Rd"), "1/16 simpsons road");
  assert.equal(canonicalAddress("Uni1 16 Simpsons Rd"), "1/16 simpsons road");
  assert.equal(canonicalAddress("16 Simpsons Rd"), "16 simpsons road");
  assert.equal(addressesMatch("16 Simpsons Rd", "2/16 Simpsons Rd"), false);
  assert.equal(addressesMatch("2/16 Simpsons Road", "Unit 2/16 Simpsons Rd"), true);
  assert.equal(addressesMatch("Unit 2/16 Simpsons Rd, Box Hill", "2/16 Simpsons Rd, Richmond"), false);
});

test("street types match only as the last word, so St Kilda Rd keeps its leading St", () => {
  assert.equal(canonicalAddress("St Kilda Rd"), "st kilda road");
  assert.equal(canonicalAddress("St Kilda Road, St Kilda VIC 3182"), "st kilda road");
  assert.equal(addressesMatch("St Kilda Rd", "St Kilda Road, St Kilda VIC 3182"), true);
  assert.notEqual(canonicalAddress("St Kilda Rd").startsWith("street"), true);
  const pairs: [string, string, string][] = [
    ["Road", "Rd", "road"],
    ["Street", "St", "street"],
    ["Avenue", "Ave", "avenue"],
    ["Avenue", "Av", "avenue"],
    ["Court", "Ct", "court"],
    ["Square", "Sq", "square"],
    ["Drive", "Dr", "drive"],
    ["Drive", "Drv", "drive"],
    ["Crescent", "Cres", "crescent"],
    ["Crescent", "Cr", "crescent"],
    ["Place", "Pl", "place"],
    ["Parade", "Pde", "parade"],
    ["Close", "Cl", "close"],
    ["Lane", "Ln", "lane"],
    ["Grove", "Gr", "grove"],
    ["Terrace", "Tce", "terrace"],
    ["Boulevard", "Bvd", "boulevard"],
    ["Boulevard", "Blvd", "boulevard"],
    ["Highway", "Hwy", "highway"],
    ["Circuit", "Cct", "circuit"],
    ["Way", "Wy", "way"],
    ["Esplanade", "Esp", "esplanade"],
    ["Rise", "Rise", "rise"],
    ["Walk", "Walk", "walk"],
    ["Track", "Track", "track"],
  ];
  for (const [full, short, word] of pairs) {
    assert.equal(canonicalAddress(`10 Smith ${full}`), `10 smith ${word}`, full);
    assert.equal(canonicalAddress(`10 Smith ${short}.`), `10 smith ${word}`, short);
    assert.equal(addressesMatch(`10 Smith ${full}, Suburb VIC 3000`, `10  Smith   ${short}.,  Suburb`), true, short);
  }
});

test("Darwin Road matches Darwin Rd with or without the suburb, and moved-out uses that key", () => {
  assert.equal(canonicalAddress("34 Darwin Road"), "34 darwin road");
  assert.equal(canonicalAddress("34 Darwin Rd, Boronia VIC 3155"), "34 darwin road");
  assert.equal(addressesMatch("34 Darwin Road", "34 Darwin Rd, Boronia VIC 3155"), true);
  assert.equal(addressesMatch("34  Darwin   Rd.,  Boronia,  VIC.  3155", "34 Darwin Road, Boronia"), true);
  assert.equal(addressesMatch("34 Darwin Rd, Boronia", "34 Darwin Rd, Templestowe"), false);
  const previous: DirectoryPerson = {
    resourceName: "people/old",
    etag: "e",
    givenName: "Old Tenant",
    familyName: "34 Darwin Road, Boronia",
    organization: "Old",
    phones: ["+61400000000"],
    emails: [],
    note: "",
  };
  const job: ContactJobInput = {
    id: "job",
    business: "emoro",
    title: "Jane_34 Darwin Rd, Boronia_Roof vent",
    address: "34 Darwin Rd, Boronia VIC 3155",
    description: "Roof vent",
    status: "New Work Order",
    tenants: [{ notionId: "n", name: "New Tenant", phone: "0412000111", email: "new@example.com", role: "tenant", googleContactId: "" }],
  };
  const moved = planContactUpsert(job, [previous], new Date("2026-11-30T02:00:00.000Z")).find((row) => row.kind === "moved-out");
  assert.equal(moved?.resourceName, "people/old");
});
