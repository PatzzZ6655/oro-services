import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { buildLocalityIndex, matchLocality, neighbourLocalities, searchPlan } from "@/lib/field-tools/address-match";
import { addressWhere, eziEqualsWhere, isSafeEzi, parseAddress, suggestWhere } from "@/lib/field-tools/address-query";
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
const portalLinks = readFileSync(new URL("../src/lib/internal/portal-links.ts", import.meta.url), "utf8");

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
  assert.equal(parseAddress("1 Smith St, Bentleigh East")?.numRoadAddress, "1 SMITH STREET");
  assert.equal(parseAddress("1 Smith St, Bentleigh East")?.locality, "BENTLEIGH EAST");
  assert.deepEqual(parseAddress("1 smith street bentleigh 3204")?.roadTypes, ["STREET"]);
  assert.equal(parseAddress("1 smith street bentleigh 3204")?.locality, "BENTLEIGH");
  assert.equal(parseAddress("1 St Kilda Rd, St Kilda")?.numRoadAddress, "1 ST KILDA ROAD");
  assert.equal(parseAddress("1 St Kilda Rd, St Kilda")?.locality, "ST KILDA");
  assert.equal(parseAddress("1 Fitzroy St St Kilda")?.numRoadAddress, "1 FITZROY STREET");
  assert.equal(parseAddress("1 Fitzroy St St Kilda")?.locality, "ST KILDA");
  assert.equal(parseAddress("22 gretna cl westmeadows")?.numRoadAddress, "22 GRETNA CLOSE");
  assert.equal(parseAddress("22 gretna cl westmeadows")?.locality, "WESTMEADOWS");
  assert.equal(parseAddress("smith street"), null);
  assert.equal(parseAddress("1 Smith Street"), null);
  const parsed = parseAddress("1 Smith St, Bentleigh");
  assert.ok(parsed);
  assert.equal(addressWhere(parsed), "num_road_address='1 SMITH STREET' AND locality_name='BENTLEIGH'");
  assert.equal(eziEqualsWhere("1 SMITH STREET"), "ezi_address='1 SMITH STREET'");
  assert.equal(isSafeEzi("2/15 SMITH STREET BENTLEIGH 3204"), true);
  assert.equal(JSON.stringify(parseAddress("1 Smith St, Bentleigh")).includes("'"), false);
});

test("tradie address forms keep the house, unit, street type and suburb", () => {
  const slash = parseAddress("2/15 Smith St, Bentleigh");
  assert.equal(slash?.unit, "2");
  assert.equal(slash?.houseNumber, "15");
  assert.equal(slash?.numRoadAddress, "2/15 SMITH STREET");
  assert.equal(slash?.locality, "BENTLEIGH");
  const words = parseAddress("Unit 2 15 Smith St, Bentleigh");
  assert.equal(words?.unit, "2");
  assert.equal(words?.houseNumber, "15");
  assert.equal(words?.roadName, "SMITH");
  const commaUnit = parseAddress("Unit 2, 15 Smith St, Bentleigh");
  assert.equal(commaUnit?.unit, "2");
  assert.equal(commaUnit?.houseNumber, "15");
  const untyped = parseAddress("1 smith bentleigh");
  assert.deepEqual(untyped?.roadTypes, []);
  assert.equal(untyped?.roadName, "SMITH");
  assert.equal(untyped?.locality, "BENTLEIGH");
  assert.equal(parseAddress("1 smith bentleigh east")?.locality, "BENTLEIGH EAST");
  assert.equal(parseAddress("10 ocean ave, black rock")?.roadTypes[0], "AVENUE");
  assert.equal(parseAddress("4 court ct, preston")?.roadTypes[0], "COURT");
  assert.equal(parseAddress("8 hill cres, box hill")?.roadTypes[0], "CRESCENT");
  assert.equal(parseAddress("3 bay dr, mount eliza")?.roadTypes[0], "DRIVE");
  assert.equal(parseAddress("6 pine gr, surrey hills")?.roadTypes[0], "GROVE");
  assert.equal(parseAddress("9 beach pde, mentone")?.roadTypes[0], "PARADE");
  assert.equal(parseAddress("1 western hwy, deer park")?.roadTypes[0], "HIGHWAY");
  assert.equal(parseAddress("22 gretna cl, westmeadows")?.roadTypes[0], "CLOSE");
  assert.equal(parseAddress("5 station pl, ringwood")?.roadTypes[0], "PLACE");
  assert.equal(parseAddress("7 high tce, prahran")?.roadTypes[0], "TERRACE");
  assert.deepEqual(parseAddress("12 royal cr, richmond")?.roadTypes, ["CRESCENT", "CIRCUIT", "CROSSING"]);
  assert.equal(parseAddress("12 royal cr, richmond 3121")?.locality, "RICHMOND");
  const suggest = suggestWhere("1 smith st, bent");
  assert.match(suggest ?? "", /road_name LIKE 'SMITH%'/);
  assert.match(suggest ?? "", /locality_name LIKE 'BENT%'/);
  assert.equal(suggestWhere("1 sm"), null);
});

test("a mistyped suburb falls through to neighbouring suburbs", () => {
  const councils = [
    {
      lga_code: "322",
      water: { suburbs_if_split: { "South East Water": ["BENTLEIGH", "BENTLEIGH EAST", "ORMOND"] } },
      gas: { distributors: [] },
      electricity: { distributors: [] },
    },
  ] as unknown as CouncilRecord[];
  const index = buildLocalityIndex(councils);
  assert.deepEqual(matchLocality("bentleigh eest", index), { name: "BENTLEIGH EAST", distance: 1 });
  assert.equal(matchLocality("BENTLEIGH EAST", index)?.distance, 0);
  assert.ok(neighbourLocalities("BENTLEIGH EAST", index).includes("BENTLEIGH"));
  const parsed = parseAddress("1 Smith St, Bentleigh East");
  assert.ok(parsed);
  const plan = searchPlan(parsed, index);
  assert.equal(plan[0]?.didYouMean, false);
  assert.match(plan[0]?.where ?? "", /num_road_address='1 SMITH STREET'/);
  assert.match(plan[0]?.where ?? "", /locality_name='BENTLEIGH EAST'/);
  assert.equal(plan.some((step) => step.didYouMean && step.where.includes("BENTLEIGH") && !step.where.includes("BENTLEIGH EAST")), true);
  const crescent = parseAddress("12 royal cr, richmond");
  assert.ok(crescent);
  const crPlan = searchPlan({ ...crescent, locality: "BENTLEIGH" }, index);
  assert.match(crPlan[0]?.where ?? "", /num_road_address='12 ROYAL CRESCENT'/);
  assert.match(crPlan[1]?.where ?? "", /CIRCUIT/);
  assert.match(crPlan[1]?.where ?? "", /CROSSING/);
  const real = buildLocalityIndex(pack.councils);
  assert.ok(neighbourLocalities("BENTLEIGH EAST", real).includes("BENTLEIGH"));
  assert.equal(real.names.includes("BASS COAST"), false);
});

test("the staff portal links to field tools and not the stock dashboard", () => {
  assert.match(portalLinks, /href: "\/internal\/field-tools"/);
  assert.equal(portal.includes("tape.orosvc.com"), false);
});
