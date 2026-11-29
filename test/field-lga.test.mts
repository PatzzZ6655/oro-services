import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { addressWhere, eziEqualsWhere, parseAddress } from "@/lib/field-tools/address-query";
import {
  EXCLUDED_LGA_NAMES,
  councilByLgaCode,
  councilChoices,
  describeUtilities,
  metroCouncils,
  type CouncilPack,
  type CouncilRecord,
} from "@/lib/field-tools/lga";

const pack = JSON.parse(readFileSync(new URL("../data/field-tools/councils.json", import.meta.url), "utf8")) as CouncilPack;
const portal = readFileSync(new URL("../src/app/internal/(portal)/page.tsx", import.meta.url), "utf8");

function council(name: string): CouncilRecord {
  const found = pack.councils.find((item) => item.lga_name === name);
  assert.ok(found, name);
  return found;
}

test("the pack is the 31 metropolitan councils and drops the fringe", () => {
  assert.equal(pack.councils.length, 31);
  assert.equal(metroCouncils(pack).length, 31);
  const names = pack.councils.map((item) => item.lga_name);
  for (const excluded of EXCLUDED_LGA_NAMES) assert.equal(names.includes(excluded), false);
  assert.equal(councilByLgaCode(pack, "304"), null);
  assert.equal(councilByLgaCode(pack, "322")?.council_name, "Glen Eira City Council");
  assert.equal(councilByLgaCode(pack, " 322 ")?.lga_code, "322");
  const choices = councilChoices(pack);
  assert.equal(choices.length, 31);
  assert.deepEqual(
    choices.map((item) => item.name),
    [...choices.map((item) => item.name)].sort((a, b) => a.localeCompare(b, "en-AU")),
  );
});

test("a fringe council in the raw list is still excluded", () => {
  const glen = council("GLEN EIRA");
  const fringe = { ...glen, lga_name: "BASS COAST", lga_code: "304", classification: "fringe_east_southeast" };
  const mixed = { ...pack, councils: [fringe, glen] };
  assert.deepEqual(
    metroCouncils(mixed).map((item) => item.lga_code),
    ["322"],
  );
});

test("Glen Eira maps Bentleigh East to the United Energy suburb list and keeps the other distributor", () => {
  const utilities = describeUtilities(pack, council("GLEN EIRA"), "Bentleigh East");
  assert.deepEqual(
    utilities.electricity.providers.map((item) => [item.name, item.match, item.onSuburbList]),
    [
      ["United Energy", "match", true],
      ["CitiPower", "other", null],
    ],
  );
  assert.equal(utilities.electricity.split, true);
  assert.match(utilities.electricity.note ?? "", /Confirm on the address-check link/);
  assert.equal(utilities.electricity.providers[0]?.addressCheckUrl, "https://www.energy.vic.gov.au/households/find-your-energy-distributor");
  assert.equal(utilities.water.providers.length, 1);
  assert.equal(utilities.water.providers[0]?.name, "South East Water");
  assert.equal(utilities.water.providers[0]?.match, "only");
  assert.equal(utilities.water.split, false);
  assert.equal(utilities.gas.providers[0]?.name, "Multinet");
  assert.equal(utilities.gas.providers[0]?.onSuburbList, true);
  assert.ok(utilities.gas.providers[0]?.phones.some((phone) => phone.label === "General" && phone.url));
  assert.ok(utilities.gas.providers[0]?.applications.some((link) => link.label === "New connection" && link.url));
  assert.ok(utilities.gas.providers[0]?.sourceUrl);
});

test("split water and gas use the official suburb list, including mixed localities", () => {
  const cardinia = describeUtilities(pack, council("CARDINIA"), "Emerald");
  assert.equal(cardinia.water.split, true);
  assert.deepEqual(
    cardinia.water.providers.map((item) => [item.name, item.match]),
    [
      ["South East Water", "mixed"],
      ["Yarra Valley Water", "mixed"],
    ],
  );
  const bayles = describeUtilities(pack, council("CARDINIA"), "Bayles");
  assert.deepEqual(
    bayles.water.providers.map((item) => [item.name, item.match]),
    [
      ["South East Water", "match"],
      ["Yarra Valley Water", "other"],
    ],
  );
  const hillside = describeUtilities(pack, council("BRIMBANK"), "Hillside");
  assert.deepEqual(
    hillside.gas.providers.map((item) => [item.name, item.match]),
    [
      ["AusNet", "mixed"],
      ["AGN", "mixed"],
    ],
  );
  const deerPark = describeUtilities(pack, council("BRIMBANK"), "Deer Park");
  assert.deepEqual(
    deerPark.gas.providers.map((item) => [item.name, item.match]),
    [
      ["AusNet", "match"],
      ["AGN", "other"],
    ],
  );
  const noSuburb = describeUtilities(pack, council("CARDINIA"), null);
  assert.equal(noSuburb.water.providers.every((item) => item.match === "other"), true);
  assert.match(noSuburb.water.note ?? "", /No suburb was available/);
});

test("null council links stay visible as empty values", () => {
  const view = describeUtilities(pack, council("MELBOURNE"), null);
  assert.ok(view.water.providers.length > 0);
  const melbourne = council("MELBOURNE");
  assert.equal(melbourne.building_permits, null);
  assert.equal(melbourne.planning_permits, null);
});

test("address text becomes a Vicmap street and suburb query", () => {
  assert.deepEqual(parseAddress("1 Smith St, Bentleigh East"), { numRoadAddress: "1 SMITH STREET", locality: "BENTLEIGH EAST" });
  assert.deepEqual(parseAddress("1 smith street bentleigh 3204"), { numRoadAddress: "1 SMITH STREET", locality: "BENTLEIGH" });
  assert.deepEqual(parseAddress("1 St Kilda Rd, St Kilda"), { numRoadAddress: "1 ST KILDA ROAD", locality: "ST KILDA" });
  assert.deepEqual(parseAddress("1 Fitzroy St St Kilda"), { numRoadAddress: "1 FITZROY STREET", locality: "ST KILDA" });
  assert.deepEqual(parseAddress("22 gretna cl westmeadows"), { numRoadAddress: "22 GRETNA CLOSE", locality: "WESTMEADOWS" });
  assert.equal(parseAddress("smith street"), null);
  assert.equal(parseAddress("1 Smith Street"), null);
  const parsed = parseAddress("1 Smith St, Bentleigh");
  assert.ok(parsed);
  assert.equal(addressWhere(parsed), "num_road_address='1 SMITH STREET' AND locality_name='BENTLEIGH'");
  assert.equal(eziEqualsWhere("1 SMITH STREET"), "ezi_address='1 SMITH STREET'");
  assert.equal(JSON.stringify(parseAddress("1 Smith St, Bentleigh")).includes("'"), false);
});

test("the staff portal links to field tools and not the stock dashboard", () => {
  assert.match(portal, /href="\/internal\/field-tools"/);
  assert.equal(portal.includes("tape.orosvc.com"), false);
});
