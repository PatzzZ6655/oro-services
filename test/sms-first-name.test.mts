import assert from "node:assert/strict";
import test from "node:test";
import { tenantChaseSms } from "@/lib/job-status/copy";
import { arrivalSms, nextVisitSms } from "@/lib/jobs-app/next-visit";
import { bookedTenantSms, groupGreeting } from "@/lib/jobs-app/sms";
import { voucherSmsTemplates } from "@/lib/jobs-app/voucher";
import { onTheWayDefault, onTheWayGreetingName, onTheWayVariants } from "@/lib/sms-on-the-way";
import { fillSmsTemplate } from "@/lib/sms-templates";

const full = "Caroline Bennetts";
const agency = "Barry Plant - Jane Gao";

test("a stored full name greets by its first word, and a leading TEST is skipped", () => {
  assert.equal(groupGreeting(["TEST Pat"], 1), "Hi Pat,");
  assert.equal(groupGreeting(["TEST"], 1), "Hi TEST,");
  assert.equal(groupGreeting(["Test Tenant"], 1), "Hi Test,");
  assert.equal(groupGreeting([full], 1), "Hi Caroline,");
  assert.equal(groupGreeting([full, "Sam Lee"], 2), "Hi Caroline and Sam,");
  assert.equal(groupGreeting([], 1), "Hi,");
  assert.equal(groupGreeting([], 2), "Hi all,");
  assert.equal(
    bookedTenantSms({ names: [full], recipientCount: 1, brand: "Emoro Building", address: "99 Native Test St", scheduled: "2026-12-09" }).startsWith("Hi Caroline,\n\n"),
    true,
  );

  const chase = tenantChaseSms(1, { name: full, brand: "Emoro Building", address: "99 Native Test St", agency });
  assert.match(chase, /^Hi Caroline,\n\n/);
  assert.match(chase, /from Barry Plant for 99 Native Test St/);
  assert.equal(chase.includes("Bennetts"), false);
  assert.equal(chase.includes("Jane Gao"), false);
  assert.match(tenantChaseSms(2, { name: full, brand: "Emoro Building", address: "99 Native Test St" }), /^Hi Caroline,\n\n/);
  assert.match(tenantChaseSms(1, { name: "", brand: "Emoro Building", address: "99 Native Test St" }), /^Hi tenant,\n\n/);

  const [approved, reduced] = voucherSmsTemplates("EMB-1", full);
  assert.match(approved, /^Thanks Caroline, /);
  assert.match(reduced, /^Hi Caroline, /);
  assert.equal(approved.includes("Bennetts"), false);
  assert.equal(voucherSmsTemplates("EMB-1")[0].includes("[Name]"), true);

  assert.match(nextVisitSms({ name: full, brand: "Emoro Building", address: "99 Native Test St", date: "2026-12-09", time: "09:00" }) ?? "", /^Hi Caroline,\n\n/);
  assert.match(nextVisitSms({ name: "", brand: "Emoro Building", address: "99 Native Test St", date: "2026-12-09", time: "09:00" }) ?? "", /^Hi,\n\n/);
  assert.match(arrivalSms({ name: full, brand: "Emoro Building", address: "99 Native Test St", visit: "1", time: "09:00" }) ?? "", /^Hi Caroline,\n\n/);
  assert.match(arrivalSms({ name: "", brand: "Emoro Building", address: "99 Native Test St", visit: "1", time: "09:00" }) ?? "", /^Hi,\n\n/);
});

test("all nine on-the-way variants greet Caroline and leave the rest of the sentence", () => {
  assert.equal(onTheWayVariants.length, 9);
  for (const variant of onTheWayVariants) {
    const source = onTheWayDefault(variant.id);
    assert.match(source, /Hi \[Name\]/);
    const text = fillSmsTemplate(source, {
      name: onTheWayGreetingName(full),
      pmName: "",
      brand: "Emoro Building",
      agency: "",
      address: "99 Native Test St",
      day: "",
      time: "9am",
      mins: "15",
      reason: "",
      issue: "",
    });
    assert.match(text, /^Hi Caroline,/);
    assert.equal(text.includes("Bennetts"), false);
    assert.equal(text.includes("[Name]"), false);
  }
  assert.equal(onTheWayGreetingName(""), "");
  assert.match(fillSmsTemplate(onTheWayDefault("1"), {
    name: "",
    pmName: "",
    brand: "Emoro Building",
    agency: "",
    address: "99 Native Test St",
    day: "",
    time: "",
    mins: "",
    reason: "",
    issue: "",
  }), /^Hi tenant,/);
});
