import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { deskRowMatchesSearch, type DeskRow } from "@/lib/jobs-app/desk-list";
import { docListMatchesSearch } from "@/lib/jobs-app/doc-list";
import { listSearchMatches, normalizeAddressSearch, rewriteUnitSpellings } from "@/lib/jobs-app/list-search";

const calvin = "Unit 2/17 Calvin Cr, Doncaster East";

function job(address: string): DeskRow {
  return {
    jobId: "job-calvin",
    business: "emoro",
    address,
    title: "quote for failed items",
    status: "Quoting",
    test: false,
    main: "quoting",
    quote: null,
    invoices: [],
  };
}

test("street abbreviations and full words match in both directions", () => {
  assert.equal(deskRowMatchesSearch(job(calvin), "17 Calvin Crescent"), true);
  assert.equal(deskRowMatchesSearch(job("Unit 2/17 Calvin Crescent, Doncaster East"), "17 Calvin Cr"), true);
  assert.equal(deskRowMatchesSearch(job("Unit 2/17 Calvin Crescent, Doncaster East"), "17 Calvin Cres"), true);
  assert.equal(listSearchMatches("12 Test Street", "12 Test St"), true);
  assert.equal(listSearchMatches("12 Test St", "12 Test Street"), true);
  assert.equal(listSearchMatches("9 Other Road", "9 Other Rd"), true);
  assert.equal(listSearchMatches("9 Other Rd", "9 Other Road"), true);
});

test("current jobs-list searches still match the Calvin Crescent job", () => {
  const row = job(calvin);
  assert.equal(deskRowMatchesSearch(row, "Calvin"), true);
  assert.equal(deskRowMatchesSearch(row, "17 Calvin Cr"), true);
  assert.equal(deskRowMatchesSearch(row, "Unit 2/17"), true);
  assert.equal(deskRowMatchesSearch(row, "quote for failed"), true);
  assert.equal(deskRowMatchesSearch(row, "Doncaster East"), true);
});

test("an unrelated street type does not match", () => {
  assert.equal(deskRowMatchesSearch(job(calvin), "Calvin Road"), false);
  assert.equal(deskRowMatchesSearch(job(calvin), "17 Calvin Street"), false);
  assert.equal(listSearchMatches("Unit 2/17 Calvin Cr, Doncaster East", "Calvin Road"), false);
});

test("unit spellings of the same unit match, and a different unit does not", () => {
  const row = job(calvin);
  const sameUnit = [
    "2/17 Calvin Crescent",
    "2/17 Calvin Cr",
    "Unit 2/17 Calvin Crescent",
    "Unit 2 17 Calvin Crescent",
    "Unit 2 17 Calvin Cr",
    "U2 17 Calvin Crescent",
    "U2/17 Calvin Cr",
    "Unit 2/17 Calvin Cr",
    "2 / 17 Calvin Crescent",
    "Unit 2, 17 Calvin Cr",
  ];
  for (const query of sameUnit) {
    assert.equal(deskRowMatchesSearch(row, query), true, query);
  }
  assert.equal(deskRowMatchesSearch(row, "1/17 Calvin Crescent"), false);
  assert.equal(deskRowMatchesSearch(row, "Unit 1 17 Calvin Cr"), false);
  assert.equal(deskRowMatchesSearch(row, "U1 17 Calvin Crescent"), false);
  assert.equal(deskRowMatchesSearch(row, "Unit 3/17 Calvin Cr"), false);
  assert.equal(deskRowMatchesSearch(job("1/30 Smith St"), "Unit 1 30 Smith Street"), true);
  assert.equal(deskRowMatchesSearch(job("1/30 Smith St"), "U1 30 Smith St"), true);
  assert.equal(deskRowMatchesSearch(job("1/30 Smith St"), "Unit 1/30 Smith Street"), true);
  assert.equal(deskRowMatchesSearch(job("1/30 Smith St"), "2/30 Smith Street"), false);
});

test("unit rewrite keeps the unit number and street number together", () => {
  assert.equal(rewriteUnitSpellings("unit 2 17 calvin cr"), "2/17 calvin cr");
  assert.equal(rewriteUnitSpellings("u2 17 calvin cr"), "2/17 calvin cr");
  assert.equal(rewriteUnitSpellings("unit 2/17 calvin cr"), "2/17 calvin cr");
  assert.equal(normalizeAddressSearch(calvin), "2/17 calvin crescent doncaster east");
});

test("a street number stuck to the street name still matches the spaced address", () => {
  const address = "63 Rocklea Rd, Bulleen";
  const title = "Naomi_ 63 Rocklea Rd, Bulleen _Plumbing issue with toilets and kitchen";
  assert.equal(normalizeAddressSearch("63Rocklea rd, Bulleen"), "63 rocklea road bulleen");
  assert.equal(normalizeAddressSearch(address), "63 rocklea road bulleen");
  assert.equal(listSearchMatches(address, "63Rocklea rd, Bulleen"), true);
  assert.equal(listSearchMatches(address, "63Rocklea"), true);
  assert.equal(listSearchMatches(title, "63Rocklea rd, Bulleen"), true);
  assert.equal(listSearchMatches(title, "63Rocklea"), true);
  assert.equal(deskRowMatchesSearch({ ...job(address), title }, "63Rocklea rd, Bulleen"), true);
  assert.equal(deskRowMatchesSearch({ ...job(address), title }, "63Rocklea"), true);
  assert.equal(listSearchMatches(address, "63 Rocklea Rd, Bulleen"), true);
  assert.equal(listSearchMatches("12A Smith St", "12a smith street"), true);
  assert.equal(listSearchMatches(address, "63 Rocklea Street"), false);
});

test("quotes and tax invoices pages use the same address matching", () => {
  const quotesPage = readFileSync(new URL("../src/app/jobs/quotes/page.tsx", import.meta.url), "utf8");
  const invoicesPage = readFileSync(new URL("../src/app/jobs/invoices/page.tsx", import.meta.url), "utf8");
  const docs = readFileSync(new URL("../src/components/jobs/doc-list.tsx", import.meta.url), "utf8");
  assert.match(quotesPage, /DocList kind="quote"/);
  assert.match(invoicesPage, /DocList kind="invoice"/);
  assert.match(docs, /docListMatchesSearch/);

  const quote = { number: "EMB_Q_0100", address: calvin, amountInc: "110.00" };
  const invoice = { number: "EMB_INV_0200", address: calvin, amountInc: "220.00" };
  for (const row of [quote, invoice]) {
    assert.equal(docListMatchesSearch(row, "17 Calvin Crescent"), true, row.number);
    assert.equal(docListMatchesSearch(row, "17 Calvin Cr"), true, row.number);
    assert.equal(docListMatchesSearch(row, "17 Calvin Cres"), true, row.number);
    assert.equal(docListMatchesSearch(row, "Calvin"), true, row.number);
    assert.equal(docListMatchesSearch(row, "2/17 Calvin Crescent"), true, row.number);
    assert.equal(docListMatchesSearch(row, "Unit 2 17 Calvin Crescent"), true, row.number);
    assert.equal(docListMatchesSearch(row, "U2 17 Calvin Cr"), true, row.number);
    assert.equal(docListMatchesSearch(row, "Unit 2/17 Calvin Crescent"), true, row.number);
    assert.equal(docListMatchesSearch(row, "Calvin Road"), false, row.number);
    assert.equal(docListMatchesSearch(row, "Unit 1 17 Calvin Crescent"), false, row.number);
    assert.equal(docListMatchesSearch(row, "1/17 Calvin Cr"), false, row.number);
  }
  assert.equal(docListMatchesSearch(quote, "EMB_Q_0100"), true);
  assert.equal(docListMatchesSearch(quote, "100"), true);
  assert.equal(docListMatchesSearch(quote, "110"), true);
  assert.equal(docListMatchesSearch(invoice, "EMB_INV_0200"), true);
  assert.equal(docListMatchesSearch(invoice, "200"), true);
  assert.equal(docListMatchesSearch(invoice, "220"), true);
  assert.equal(docListMatchesSearch({ number: "EMB_INV_0200", address: "1 Test St", amountInc: "110.00" }, "200"), true);
  assert.equal(docListMatchesSearch({ number: "EMB_INV_0200", address: "1 Test St", amountInc: "110.00" }, "test street"), true);
  assert.equal(docListMatchesSearch({ number: "EMB_INV_0200", address: "1 Test St", amountInc: "110.00" }, "110"), true);
  const rockleaQuote = { number: "EMB_Q_0091", address: "63 Rocklea Rd, Bulleen", amountInc: "" };
  const rockleaInvoice = { number: "EMB_INV_0205", address: "63 Rocklea Rd, Bulleen", amountInc: "" };
  for (const row of [rockleaQuote, rockleaInvoice]) {
    assert.equal(docListMatchesSearch(row, "63Rocklea rd, Bulleen"), true, row.number);
    assert.equal(docListMatchesSearch(row, "63Rocklea"), true, row.number);
    assert.equal(docListMatchesSearch(row, "63 Rocklea Rd"), true, row.number);
  }
});
