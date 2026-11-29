import assert from "node:assert/strict";
import test from "node:test";
import { addBusinessDays, asConstructedDue, authorityFromWater, reminderState } from "@/lib/field-tools/water-steps";
import { asConstructedBusinessDays, stepsFor } from "@/lib/field-tools/water-steps-rules";

test("the address lookup picks Yarra Valley Water or South East Water", () => {
  assert.equal(authorityFromWater(["Yarra Valley Water"]), "yvw");
  assert.equal(authorityFromWater(["South East Water"]), "sew");
  assert.equal(authorityFromWater(["Yarra Valley Water", "South East Water"]), null);
  assert.equal(authorityFromWater(["Greater Western Water"]), null);
});

test("as-constructed reminders use five business days and skip weekends", () => {
  assert.equal(asConstructedBusinessDays, 5);
  assert.equal(addBusinessDays("2026-07-03", 5), "2026-07-10");
  assert.equal(asConstructedDue("2026-07-03"), "2026-07-10");
  assert.equal(reminderState("2026-07-03", "2026-07-10").status, "due");
  assert.equal(reminderState("2026-07-03", "2026-07-11").status, "overdue");
  assert.equal(reminderState("", "2026-07-11").status, "none");
});

test("handbook fees are cited and missing figures stay blank", () => {
  const yvwSewer = stepsFor("yvw", "sewer");
  const pic = yvwSewer.find((step) => step.id === "pic");
  assert.match(pic?.fee ?? "", /\$91\.28/);
  assert.match(pic?.feeSource ?? "", /2026\/27/);
  const sewPlan = stepsFor("sew", "plan").find((step) => step.id === "order-plan");
  assert.match(sewPlan?.fee ?? "", /\$36\.60/);
  assert.match(sewPlan?.fee ?? "", /\$26\.33/);
  const lpod = stepsFor("sew", "lpod").find((step) => step.id === "council");
  assert.equal(lpod?.fee, null);
  assert.equal(lpod?.timeframe, null);
  const gas = stepsFor("yvw", "gas").find((step) => step.id === "apply-gas");
  assert.equal(gas?.fee, null);
  const asCon = yvwSewer.find((step) => step.id === "as-con");
  assert.match(asCon?.timeframe ?? "", /5 business days/);
  assert.match(asCon?.timeframeSource ?? "", /Sewer Servicing Guide/);
});
