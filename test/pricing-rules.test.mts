import assert from "node:assert/strict";
import test from "node:test";
import {
  priceMaterials,
  priceVisit,
  quoteIndicativeRange,
  reconciledLabourExGstCents,
  requireService,
  roundUpToIncrement,
} from "@/lib/platform/service-catalogue/index";

function amounts(result: ReturnType<typeof priceVisit>) {
  return result.lines.map((line) => ({ kind: line.kind, label: line.label, ex: line.amountExGstCents }));
}

test("a single plumbing task charges the 1-hour minimum and 10 percent GST", () => {
  const result = priceVisit({
    tasks: [{ serviceId: "emp-plumb-unclog-waste-basin" }],
    totalOnSiteMinutes: 60,
  });
  assert.deepEqual(amounts(result), [
    {
      kind: "task_minimum",
      label: "Unclogging Waste & Basin Drain with O-Ring Replacement (1-hr Minimum)",
      ex: 30000,
    },
  ]);
  assert.equal(result.subtotalExGstCents, 30000);
  assert.equal(result.gstCents, 3000);
  assert.equal(result.totalIncGstCents, 33000);
  assert.equal(result.billedPlumbingMinutes, 60);
});

test("a single task over 1 hour rounds up to 15-minute increments", () => {
  assert.equal(roundUpToIncrement(61), 75);
  const result = priceVisit({
    tasks: [{ serviceId: "emp-plumb-unclog-waste-basin" }],
    totalOnSiteMinutes: 61,
  });
  assert.equal(result.billedPlumbingMinutes, 75);
  assert.deepEqual(
    result.lines.map((line) => [line.kind, line.amountExGstCents]),
    [
      ["task_minimum", 30000],
      ["additional_time", 3000],
    ],
  );
  assert.match(result.lines[1]!.label, /Additional On-Site Time \(15 mins @ \$30\.00 \/ 15 min\)/);
  assert.equal(result.subtotalExGstCents, 33000);
  assert.equal(result.gstCents, 3300);
});

test("same-visit multi-task billing with different rates matches the confirmed invoice breakdown", () => {
  const result = priceVisit({
    tasks: [
      { serviceId: "emp-plumb-unclog-waste-basin" },
      { serviceId: "emp-plumb-initial-leak-investigation" },
    ],
    totalOnSiteMinutes: 90,
  });
  assert.deepEqual(
    result.lines.map((line) => [line.kind, line.amountExGstCents]),
    [
      ["task_minimum", 30000],
      ["task_minimum", 18000],
      ["additional_time", 6000],
      ["same_visit_discount", -18000],
    ],
  );
  assert.match(result.lines[2]!.label, /Additional On-Site Time \(30 mins @ \$30\.00 \/ 15 min\)/);
  assert.match(result.lines[3]!.label, /Same-Visit Combined Work Discount \(Total time on site: 1\.5 hrs/);
  assert.equal(result.subtotalExGstCents, 36000);
  assert.equal(result.gstCents, 3600);
  assert.equal(result.totalIncGstCents, 39600);
  assert.equal(reconciledLabourExGstCents(result), 36000);
  assert.equal(result.totalOnSiteMinutes, 90);
});

test("same-visit tasks with identical rates waive the duplicate minimum and keep one first hour", () => {
  const result = priceVisit({
    tasks: [
      { serviceId: "emp-plumb-unclog-waste-basin" },
      { serviceId: "emp-plumb-general-first-hour" },
    ],
    totalOnSiteMinutes: 90,
  });
  assert.deepEqual(
    result.lines.map((line) => [line.kind, line.amountExGstCents]),
    [
      ["task_minimum", 30000],
      ["task_minimum", 30000],
      ["additional_time", 6000],
      ["same_visit_discount", -30000],
    ],
  );
  assert.equal(result.subtotalExGstCents, 36000);
  assert.equal(reconciledLabourExGstCents(result), 30000 + 6000);
});

test("handyman labour is $80/hr in 15-minute increments and stays off plumbing time", () => {
  const hour = priceVisit({
    tasks: [{ serviceId: "emb-handy-general-labour" }],
    totalOnSiteMinutes: 60,
  });
  assert.equal(hour.subtotalExGstCents, 8000);
  assert.equal(hour.gstCents, 800);

  const extra = priceVisit({
    tasks: [{ serviceId: "emb-handy-door-hardware" }],
    totalOnSiteMinutes: 75,
  });
  assert.deepEqual(
    extra.lines.map((line) => [line.kind, line.amountExGstCents]),
    [
      ["handyman_labour", 8000],
      ["additional_time", 2000],
    ],
  );
  assert.equal(extra.subtotalExGstCents, 10000);

  const mixed = priceVisit({
    tasks: [
      { serviceId: "emp-plumb-unclog-waste-basin" },
      { serviceId: "emb-handy-general-labour" },
    ],
    plumbingOnSiteMinutes: 60,
    handymanOnSiteMinutes: 60,
  });
  assert.equal(mixed.billedPlumbingMinutes, 60);
  assert.equal(mixed.billedHandymanMinutes, 60);
  assert.equal(mixed.subtotalExGstCents, 38000);
  assert.equal(
    mixed.lines.some((line) => line.kind === "same_visit_discount"),
    false,
  );
});

test("handyman consumables at or under $10 are included at $0, and materials over $10 take a 30 percent allowance", () => {
  const included = priceMaterials(1000);
  assert.equal(included.kind, "consumables");
  assert.equal(included.amountExGstCents, 0);

  const under = priceVisit({
    tasks: [{ serviceId: "emb-handy-general-labour" }],
    totalOnSiteMinutes: 60,
    materialsCostExGstCents: 999,
  });
  assert.equal(under.lines.at(-1)?.kind, "consumables");
  assert.equal(under.lines.at(-1)?.amountExGstCents, 0);
  assert.equal(under.subtotalExGstCents, 8000);

  const over = priceVisit({
    tasks: [{ serviceId: "emb-handy-general-labour" }],
    totalOnSiteMinutes: 60,
    materialsCostExGstCents: 1001,
  });
  const materials = over.lines.at(-1)!;
  assert.equal(materials.kind, "materials");
  assert.equal(materials.amountExGstCents, 1001 + 300);
  assert.equal(
    over.lines.some((line) => /sourcing|travel labour/i.test(line.label) && line.kind !== "materials"),
    false,
  );
  assert.equal(over.subtotalExGstCents, 8000 + 1301);
  assert.equal(over.gstCents, 800 + 130);
});

test("specialist leak detection returns the $550–$750 inc GST indicative range", () => {
  const quote = quoteIndicativeRange(requireService("emp-partner-specialist-leak-detection"));
  assert.equal(quote.minExGstCents, 50000);
  assert.equal(quote.maxExGstCents, 68182);
  assert.equal(quote.minGstCents, 5000);
  assert.equal(quote.maxGstCents, 6818);
  assert.equal(quote.minIncGstCents, 55000);
  assert.equal(quote.maxIncGstCents, 75000);
  assert.equal(quote.minExGstCents + quote.minGstCents, quote.minIncGstCents);
  assert.equal(quote.maxExGstCents + quote.maxGstCents, quote.maxIncGstCents);

  const result = priceVisit({
    tasks: [{ serviceId: "emp-partner-specialist-leak-detection" }],
  });
  assert.equal(result.indicativeRanges.length, 1);
  assert.equal(result.lines[0]?.kind, "indicative_range");
  assert.match(result.lines[0]!.label, /\$550\.00–\$750\.00 inc GST/);
  assert.equal(result.lines[0]!.label.includes("ex GST"), false);
  assert.equal(result.subtotalExGstCents, 0);
});
