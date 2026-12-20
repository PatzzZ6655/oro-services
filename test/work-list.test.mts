import assert from "node:assert/strict";
import test from "node:test";
import { introBody } from "@/lib/jobs-app/intro-email";
import { formatWorkList, workListLines } from "@/lib/jobs-app/tenant-text";
import { firstBookingSms } from "@/lib/sms-first-booking";

const closing = "When suits you for us to come by? Happy to work around you, including after 5pm or weekends. Thanks!";

test("a work list drops numbering, uses a bullet only when there are several, and can be empty", () => {
  assert.deepEqual(workListLines(""), []);
  assert.equal(formatWorkList("1. water leaking out the front of the house in the gutter"), "water leaking out the front of the house in the gutter");
  assert.equal(formatWorkList("1) Loose tap"), "Loose tap");
  assert.equal(formatWorkList("1 - Gutter leak"), "Gutter leak");
  assert.equal(
    formatWorkList("1. Tap\n2) Lock\n3 - Toilet"),
    "• Tap\n• Lock\n• Toilet",
  );
  assert.equal(formatWorkList("• Already marked\n- Second"), "• Already marked\n• Second");
  assert.equal(formatWorkList("Notes: staff only\n1. Real work"), "Real work");
  assert.equal(formatWorkList("quote for failed items Created by ORO Jobs from a screenshot - please verify"), "quote for failed items");
  assert.equal(formatWorkList("quote for failed items\nCreated by ORO Jobs from a screenshot - please verify"), "quote for failed items");
});

test("the 9 Para St first booking and intro use one unmarked line and a blank line before the next sentence", () => {
  const description = "1. water leaking out the front of the house in the gutter";
  const sms = firstBookingSms({
    greetingName: "Sam",
    brand: "Emoro Building",
    address: "9 Para St, Balwyn",
    agency: "Barry Plant",
    description,
  });
  assert.equal(sms, [
    "Hi Sam,",
    "",
    "Pat from Emoro Building here. We've got a work order from Barry Plant for 9 Para St, Balwyn:",
    "water leaking out the front of the house in the gutter",
    "",
    closing,
  ].join("\n"));
  const intro = introBody({
    business: "emoro",
    brand: "Emoro Building",
    address: "9 Para St, Balwyn",
    pmAgency: "Barry Plant",
    desc: description,
    tenants: [{ name: "Sam Lee", email: "sam@example.com" }],
  }, "Sam");
  assert.match(intro, /repair at 9 Para St, Balwyn:\n\nwater leaking out the front of the house in the gutter\n\nOur tradie will be in touch/);
  assert.equal(intro.includes("1. "), false);
});
