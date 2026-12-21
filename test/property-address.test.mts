import assert from "node:assert/strict";
import test from "node:test";
import { extractAustralianStreetAddress, isAgencyOfficeAddress, jobPropertyAddress } from "@/lib/jobs-app/property-address";
import { normalisePropertyAddress } from "@/lib/jobs-app/job-place";

const summit = "Unit 1/57 Summit Dr, Bulleen, VIC, 3105";
const agency = "The Barry Plant Eastern Group";

test("a job-site street address is kept when the payer name is in the same text", () => {
  assert.equal(normalisePropertyAddress(jobPropertyAddress(summit, { agency })), "Unit 1/57 Summit Dr, Bulleen");
  const mixed = `${summit} Payer: ${agency}`;
  assert.equal(isAgencyOfficeAddress(mixed, agency), false);
  assert.equal(normalisePropertyAddress(jobPropertyAddress(mixed, { agency })), "Unit 1/57 Summit Dr, Bulleen");
  assert.equal(extractAustralianStreetAddress(mixed, agency), summit);
});

test("a known agency office address is still filtered out", () => {
  const office = "518 Whitehorse Road, Mitcham VIC, Aus…";
  assert.equal(isAgencyOfficeAddress(office, "Barry Plant"), true);
  assert.equal(jobPropertyAddress(office, { agency: "Barry Plant" }), "");
  assert.equal(jobPropertyAddress("Barry Plant ABN 12 345 678 901, 518 Whitehorse Road", { agency: "Barry Plant" }), "");
  assert.equal(extractAustralianStreetAddress(office, "Barry Plant"), "");
});

test("fallback extraction finds an Australian street address in mixed screenshot text", () => {
  assert.equal(extractAustralianStreetAddress(`Posted job ${summit} Payer: ${agency}`, agency), summit);
  assert.equal(extractAustralianStreetAddress("1/57 Summit Dr, Bulleen, VIC 3105", agency), "1/57 Summit Dr, Bulleen, VIC 3105");
  assert.equal(extractAustralianStreetAddress("Lot 12 Example Street, Suburbia VIC 3000"), "Lot 12 Example Street, Suburbia VIC 3000");
});
