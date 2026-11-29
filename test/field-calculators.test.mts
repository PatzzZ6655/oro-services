import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  addGst,
  bagCount,
  hypotenuse,
  inchesToMm,
  mmToInches,
  nearestFraction,
  paintLitres,
  parseInches,
  pipeFallMm,
  pipeInternalLitres,
  rectangleAreaM2,
  rectangularVolumeM3,
  removeGst,
  rightAngleDelta,
  stairCheck,
  triangle345,
} from "@/lib/field-tools/calculators";
import { fieldConstants, UNVERIFIED_TAG } from "@/lib/field-tools/constants";

test("3-4-5 and Pythagoras", () => {
  assert.equal(hypotenuse(3, 4), 5);
  assert.equal(rightAngleDelta(3, 4, 5), 0);
  assert.equal(rightAngleDelta(3, 4, 6), 1);
  assert.deepEqual(triangle345(2), { three: 6, four: 8, five: 10 });
  assert.equal(hypotenuse(0, 4), null);
  assert.equal(triangle345(0), null);
});

test("inches, fractions and millimetres", () => {
  assert.equal(parseInches("1 1/2"), 1.5);
  assert.equal(parseInches("1-1/2"), 1.5);
  assert.equal(parseInches("1/2"), 0.5);
  assert.equal(parseInches("2.5"), 2.5);
  assert.equal(parseInches("1/0"), null);
  const mm = inchesToMm(1.5);
  assert.ok(mm != null && Math.abs(mm - 38.1) < 1e-9);
  assert.equal(mmToInches(25.4), 1);
  assert.equal(nearestFraction(1.5, 16)?.text, "1 1/2");
  assert.equal(nearestFraction(0.5, 16)?.text, "1/2");
  assert.equal(nearestFraction(0.99, 16)?.text, "1");
});

test("pipe fall uses the gradient the user supplies", () => {
  assert.equal(pipeFallMm(4, 40), 100);
  assert.equal(pipeFallMm(6, 60), 100);
  assert.equal(pipeFallMm(10, 100), 100);
  assert.equal(pipeFallMm(4, 0), null);
  assert.equal(fieldConstants.sanitaryGrades.status, "unconfirmed");
  assert.equal(fieldConstants.sanitaryGrades.values, null);
  assert.equal(fieldConstants.coverDepths.status, "unconfirmed");
  assert.equal(fieldConstants.coverDepths.values, null);
});

test("concrete, paint, pipe volume and GST", () => {
  assert.equal(rectangularVolumeM3(1, 1, 0.1), 0.1);
  assert.equal(bagCount(0.1, 0.01), 10);
  assert.equal(bagCount(0.011, 0.01), 2);
  assert.equal(rectangleAreaM2(4, 2.5), 10);
  assert.equal(paintLitres(10, 2, 10), 2);
  const litres = pipeInternalLitres(100, 1);
  assert.ok(litres != null);
  assert.ok(Math.abs(litres - Math.PI * 2.5) < 1e-9);
  assert.equal(addGst(100), 110);
  assert.equal(removeGst(110), 100);
  assert.equal(addGst(-1), null);
  assert.equal(fieldConstants.gst.rate, 0.1);
  assert.equal(fieldConstants.concreteBagYieldM3.status, "unverified");
  assert.equal(fieldConstants.paintCoverageM2PerLitre.status, "unverified");
});

test("NCC stair limits", () => {
  const pass = stairCheck(190, 240, "stairs", 8);
  assert.ok(pass?.every((check) => check.pass));
  assert.equal(stairCheck(191, 240, "stairs")?.find((check) => check.id === "riser")?.pass, false);
  assert.equal(stairCheck(180, 250, "stairs", 1)?.find((check) => check.id === "flight")?.pass, false);
  assert.equal(stairCheck(180, 250, "stairs", 19)?.find((check) => check.id === "flight")?.pass, false);
  const spiral = stairCheck(220, 210, "spiral");
  assert.equal(spiral?.every((check) => check.pass), true);
  assert.equal(stairCheck(220, 370, "spiral")?.find((check) => check.id === "slope")?.pass, false);
  const infrequent = stairCheck(225, 215, "infrequent", 2);
  assert.equal(infrequent?.every((check) => check.pass), true);
  assert.equal(stairCheck(129, 215, "infrequent")?.find((check) => check.id === "riser")?.pass, false);
  assert.deepEqual(fieldConstants.stairs.tables.stairs, {
    riser: { min: 115, max: 190 },
    going: { min: 240, max: 355 },
    slope: { min: 550, max: 700 },
  });
});

test("unverified figures stay tagged and unconfirmed tables are not coded as grades", () => {
  assert.equal(UNVERIFIED_TAG, "unverified - check standard");
  const calculators = readFileSync(new URL("../src/components/field-tools/calculators.tsx", import.meta.url), "utf8");
  assert.match(calculators, /UNVERIFIED_TAG/);
  assert.equal(calculators.includes("2.50%"), false);
  assert.equal(calculators.includes("1.65"), false);
  const constants = readFileSync(new URL("../src/lib/field-tools/constants.ts", import.meta.url), "utf8");
  assert.equal(constants.includes("2.50"), false);
  assert.equal(constants.includes("450"), false);
});
