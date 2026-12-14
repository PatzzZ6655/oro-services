import assert from "node:assert/strict";
import test from "node:test";

import { groupGreeting, messageBody, smsHref, smsPeople } from "@/lib/jobs-app/sms";
import { formatTenantSms } from "@/lib/jobs-app/sms-layout";
import { departSms } from "@/lib/platform/depart/plan";
import { leaveSms } from "@/lib/platform/leave/sms-text";
import { firstBookingSms } from "@/lib/sms-first-booking";

const address = "Unit 3/936 Station St, Box Hill North";

test("one, two, and three tenants share one greeting, and a placeholder is hidden", () => {
  assert.equal(groupGreeting(["Alysha McKinnon"], 1), "Hi Alysha,");
  assert.equal(groupGreeting(["Alysha McKinnon", "Gareth Boyle"], 2), "Hi Alysha and Gareth,");
  assert.equal(groupGreeting(["Alysha McKinnon", "Gareth Boyle", "Jo Park"], 3), "Hi all,");
  assert.equal(groupGreeting(["Alysha McKinnon", "Vacant", "Unknown"], 3), "Hi Alysha,");
  assert.equal(groupGreeting(["Vacant", "Unknown"], 2), "Hi all,");
  assert.deepEqual(
    smsPeople([
      { name: "Alysha McKinnon", phone: "0412 000 111" },
      { name: "Vacant", phone: "0412 000 222" },
      { name: "Gareth Boyle", phone: "0400 000 000" },
    ]).map((person) => person.name),
    ["Alysha McKinnon"],
  );
});

test("job complete, depart, and the first booking use a blank line after the greeting", () => {
  const complete = leaveSms({
    name: "Alysha McKinnon",
    brand: "Emoro Building",
    address,
    outcome: "complete",
    reviewLink: "https://www.orosvc.com/rate/example",
    voucher: "As a thank-you, here's a $60 voucher just for you: EMB-3B1DC2 (min. spend $150, valid until 14 Mar 2027, T&Cs apply). Mention it when you book your own job with us and we'll take $60 off.",
  });
  assert.equal(complete, [
    "Hi Alysha,",
    "",
    "The works at Unit 3/936 Station St, Box Hill North are now complete. Thank you for your cooperation and understanding, and all the best!",
    "",
    "If you were happy with our work, we'd really appreciate a review:",
    "https://www.orosvc.com/rate/example",
    "",
    "As a thank-you, here's a $60 voucher just for you: EMB-3B1DC2 (min. spend $150, valid until 14 Mar 2027, T&Cs apply). Mention it when you book your own job with us and we'll take $60 off.",
    "",
    "- Emoro Building",
  ].join("\n"));

  const grouped = messageBody(complete, ["Alysha McKinnon", "Gareth Boyle"], 2);
  assert.match(grouped, /^Hi Alysha and Gareth,\n\nThe works at/);
  assert.equal(grouped.includes("up next"), false);

  const depart = departSms({ name: "Alysha McKinnon", brand: "Emoro Building", address, visit: 1, status: "In Progress", kind: "repair" });
  assert.equal(depart, [
    "Hi Alysha,",
    "",
    `This is Emoro Building. Your repair job at ${address} is up next on our schedule today, and we'll visit you shortly. Thank you.`,
    "",
    "- Emoro Building",
  ].join("\n"));
  const departGroup = messageBody(depart, ["Alysha McKinnon", "Gareth Boyle"], 2);
  assert.match(departGroup, /^Hi Alysha and Gareth,\n\nThis is Emoro Building\./);

  const booking = firstBookingSms({
    greetingName: "Alysha and Gareth",
    brand: "Emoro Building",
    address,
    agency: "Barry Plant",
    description: "1. Fence is leaning",
  });
  assert.match(booking, /^Hi Alysha and Gareth,\n\nPat from Emoro Building here\./);
  assert.match(booking, /\n\nWhen suits you for us to come by\?/);
  assert.equal(booking.includes("•"), false);

  const href = smsHref(["+61412000111", "+61412000222"], complete);
  assert.ok(href);
  assert.match(href.href, /%0A%0A/);
  assert.equal(href.href.includes("\n"), false);
  assert.equal(formatTenantSms(complete), complete);
});
