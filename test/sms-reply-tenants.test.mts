import assert from "node:assert/strict";
import test from "node:test";

import { smsHref } from "@/lib/jobs-app/sms";
import { fillSmsTemplate } from "@/lib/sms-templates";
import { firstBookingGreetingName, firstBookingSms } from "@/lib/sms-first-booking";
import { smsReplyPrompt } from "@/lib/sms-reply";
import {
  defaultSmsTenants,
  firstBookingTenantPhones,
  replaceSmsGreeting,
  smsGroupOpenHref,
  smsAgencyName,
  smsReplyGreetingName,
  toggleSmsTenant,
  visibleSmsTenants,
} from "@/lib/sms-reply-tenants";
import type { SmsJobContact } from "@/lib/sms-reply-jobs";

const tenants: SmsJobContact[] = [
  { name: "Sam Lee", phone: "0412 345 678" },
  { name: "Alex Chen", phone: "0412 345 679" },
  { name: "Jo Park", phone: "0412 345 670" },
  { name: "Vacant", phone: "0412 345 671" },
  { name: "Unknown", phone: "0412 345 672" },
  { name: "Pat Real", phone: "0411 111 111" },
];

test("placeholder tenants stay hidden, and the default is every valid tenant", () => {
  const visible = visibleSmsTenants(tenants);
  assert.deepEqual(visible.map((contact) => contact.name), ["Sam Lee", "Alex Chen", "Jo Park"]);
  assert.deepEqual(defaultSmsTenants(visible), ["+61412345678", "+61412345679", "+61412345670"]);
  assert.deepEqual(defaultSmsTenants(visible, "0412345679"), ["+61412345679", "+61412345678", "+61412345670"]);
  assert.deepEqual(defaultSmsTenants([{ name: "Sam Lee", phone: "0412345678" }]), ["+61412345678"]);
});

test("tapping adds a tenant and the last selected tenant stays", () => {
  const visible = visibleSmsTenants(tenants);
  const one = toggleSmsTenant(visible, [], "+61412345678");
  assert.deepEqual(one, ["+61412345678"]);
  const two = toggleSmsTenant(visible, one, "0412 345 679");
  assert.deepEqual(two, ["+61412345678", "+61412345679"]);
  const still = toggleSmsTenant(visible, one, "+61412345678");
  assert.deepEqual(still, ["+61412345678"]);
  assert.deepEqual(toggleSmsTenant(visible, two, "+61412345678"), ["+61412345679"]);
});

test("two tenants share a greeting and one group message, and one tenant keeps the old link", () => {
  const english = "Hi [Name], confirming we'll be at [Address] on [Day Date] around [Time]. Please reply YES, or let me know if another time suits better. Thanks, Pat – [Brand]";
  const fields = { pmName: "", brand: "Emoro Building", agency: "", address: "12 Test St", day: "Tue 9/12", time: "9am", mins: "", reason: "", issue: "" };
  const pair = [{ name: "Sam Lee" }, { name: "Alex Chen" }];
  assert.equal(smsReplyGreetingName(pair), "Sam and Alex");
  assert.equal(fillSmsTemplate(english, { ...fields, name: smsReplyGreetingName(pair) }), ["Hi Sam and Alex,", "", "Confirming we'll be at 12 Test St on Tue 9/12 around 9am. Please reply YES, or let me know if another time suits better. Thanks, Pat – Emoro Building"].join("\n"));
  assert.equal(smsReplyGreetingName([...pair, { name: "Jo Park" }]), "all");
  assert.match(fillSmsTemplate(english, { ...fields, name: "all" }), /^Hi all,/);
  assert.equal(smsReplyGreetingName([{ name: "Caroline Bennetts" }]), "Caroline");
  assert.equal(smsAgencyName("Barry Plant - Jane Gao"), "Barry Plant");
  assert.equal(smsAgencyName("Barry Plant"), "Barry Plant");
  const fromAgency = firstBookingSms({
    greetingName: "Caroline",
    brand: "Emoro Building",
    address: "Unit 3/46 Brougham St, Kew",
    agency: "Barry Plant - Jane Gao",
    description: "Kitchen sink tap - the tap is loose.",
    details: { area: "inside", time: "half", visits: "1" },
  });
  assert.match(fromAgency, /^Hi Caroline,\n\nPat from Emoro Building here\. We've got a work order from Barry Plant for Unit 3\/46 Brougham St, Kew:/);
  assert.equal(fromAgency.includes("Jane"), false);
  const body = "Hi Sam and Alex, see you Tuesday.";
  const group = smsGroupOpenHref(["0412345678", "0412345679"], body);
  assert.equal(group, `sms://open?addresses=+61412345678,+61412345679&body=${encodeURIComponent(body)}`);
  assert.equal(smsHref(["0412345678"], "Hi Sam Lee, see you Tuesday.")?.href, `sms:+61412345678&body=${encodeURIComponent("Hi Sam Lee, see you Tuesday.")}`);
  assert.equal(replaceSmsGreeting("Hi Sam Lee, see you Tuesday.", "Sam and Alex"), "Hi Sam and Alex, see you Tuesday.");
});

test("the first booking text quotes the intro work list and drops a missing detail", () => {
  const description = [
    "Kitchen sink tap - the tap is loose and wobbles when used.",
    "Door locks - the locks on a couple of the doors are loose and wobbly.",
    "Master bedroom ensuite toilet - the flush may be faulty, as water keeps running into the toilet bowl after flushing.",
  ].join("\n");
  const text = firstBookingSms({
    greetingName: firstBookingGreetingName([{ name: "Awais Khan" }]),
    brand: "Emoro Building",
    address: "Unit 2/55 Thea Gr, Doncaster East",
    description,
    details: { area: "inside", time: "half", visits: "1" },
  });
  assert.equal(text, [
    "Hi Awais,",
    "",
    "Pat from Emoro Building here. We've got a work order for Unit 2/55 Thea Gr, Doncaster East:",
    "• Kitchen sink tap - the tap is loose and wobbles when used.",
    "• Door locks - the locks on a couple of the doors are loose and wobbly.",
    "• Master bedroom ensuite toilet - the flush may be faulty, as water keeps running into the toilet bowl after flushing.",
    "",
    "We'll need someone home to let us in. It should take about half a day, just one visit. When suits you for us to come by? Happy to work around you, including after 5pm or weekends. Thanks!",
  ].join("\n"));
  const outside = firstBookingSms({
    greetingName: firstBookingGreetingName([{ name: "Sam Lee" }, { name: "Alex Chen" }]),
    brand: "Emporo Plumbing",
    address: "9 Hill Court",
    description: "1. Leaking tap - water runs after the tap is closed.",
    details: { area: "outside", time: "hours", visits: "" },
  });
  assert.match(outside, /^Hi Sam and Alex,\n\nPat from Emporo Plumbing here/);
  assert.match(outside, /Leaking tap - water runs after the tap is closed\./);
  assert.equal(outside.includes("1. "), false);
  assert.match(outside, /You won't need to be home\. It should take about 1–2 hours\. When suits you/);
  assert.equal(outside.includes("visit"), false);
  assert.equal(firstBookingSms({ greetingName: "Sam", brand: "Emoro Building", address: "1 Test St", description: "", details: {} }), "");
  const look = firstBookingSms({
    greetingName: "Awais",
    brand: "Emoro Building",
    address: "Unit 2/55 Thea Gr, Doncaster East",
    description: "Kitchen sink tap - the tap is loose.",
    details: { area: "inside", time: "inspect", visits: "1" },
  });
  assert.match(look, /We'll need someone home to let us in\. We'll need to take a look first to confirm how long it'll take\./);
  assert.equal(look.includes("one visit"), false);
  assert.equal(look.includes("half a day"), false);
  assert.equal(firstBookingGreetingName([{ name: "Awais Khan" }, { name: "Sam Lee" }, { name: "Jo Park" }]), "all");
  const quote = firstBookingSms({
    greetingName: firstBookingGreetingName([{ name: "Siavash Jafari" }, { name: "Marzia Safarvandi" }]),
    brand: "Emoro Building",
    address: "Unit 2/17 Calvin Cr, Doncaster East",
    agency: "Barry Plant - Jane Gao",
    description: "Kitchen tap is dripping.",
    details: { area: "inside", time: "quote", visits: "1" },
  });
  assert.equal(quote, [
    "Hi Siavash and Marzia,",
    "",
    "Pat from Emoro Building here. We've got a work order from Barry Plant for Unit 2/17 Calvin Cr, Doncaster East:",
    "Kitchen tap is dripping.",
    "",
    "We'll need someone home to let us in. We'll first visit to inspect the work and prepare a quote for your property manager to approve. Once it's approved, we'll be in touch to arrange a time for the repair. When suits you for us to come by? Happy to work around you, including after 5pm or weekends. Thanks!",
  ].join("\n"));
  assert.equal(quote.includes("Jane"), false);
  assert.equal(quote.includes("one visit"), false);
  const group = smsGroupOpenHref(["+61452261820", "0430016655"], quote);
  assert.match(group, /^sms:\/\/open\?addresses=\+61452261820,\+61430016655&body=/);
  assert.equal(decodeURIComponent(group.split("body=")[1] ?? ""), quote);
  assert.deepEqual(firstBookingTenantPhones(visibleSmsTenants(tenants).slice(0, 2)), ["+61412345678", "+61412345679"]);
});

test("the draft prompt names every selected tenant", () => {
  const prompt = smsReplyPrompt({
    customerMessage: "Can you come Tuesday?",
    intent: "说明周二下午可以",
    brand: "emoro",
    customerName: "Sam and Alex",
    tenants: ["Sam Lee", "Alex Chen"],
  });
  assert.match(prompt.user, /Customer name: Sam and Alex/);
  assert.match(prompt.user, /Selected tenants: Sam Lee, Alex Chen/);
  assert.match(prompt.user, /Write one message for every selected tenant/);
  const alone = smsReplyPrompt({ customerMessage: "When?", intent: "回他可以", brand: "", customerName: "Sam", tenants: ["Sam Lee"] });
  assert.equal(alone.user.includes("Selected tenants"), false);
});
