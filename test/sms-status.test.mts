import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { smsComposeHref } from "@/lib/sms-link";
import { isSmsChooserUrl, smsChooserFromParams } from "@/lib/sms-chooser";
import { findSmsPick, searchSmsPicks, smsPicksFromPages, type SmsPick } from "@/lib/sms-job-pick";
import { choiceAtSentenceStart, onTheWayApproved, resolveOnTheWay } from "@/lib/sms-on-the-way";
import { fillSmsTemplate, suggestTemplates } from "@/lib/sms-templates";

const fields = {
  name: "Test Tenant",
  pmName: "Test PM",
  brand: "Emoro Building",
  agency: "Test Agency",
  address: "12 Test Street",
  day: "Wed 25/11",
  time: "9am",
  mins: "15",
  reason: "",
  issue: "",
};

test("on-the-way sentences keep the approved slash choices", () => {
  assert.equal(
    onTheWayApproved("1"),
    "Hi [Name], it's Pat from [Brand]. Your repair at [Address] is up next on our schedule today, and we'll see you shortly. Thanks!",
  );
  assert.equal(
    onTheWayApproved("2"),
    "Hi [Name], it's Pat from [Brand]. Just grabbing materials for the job at [Address] / finishing up another job first, then heading to you. Should be there around [Time] / in about [xx] mins. Thanks!",
  );
  assert.equal(
    onTheWayApproved("3"),
    "Hi [Name], Pat from [Brand] here. On my way to [Address] now, about [xx] mins away / should be there around [Time]. See you soon!",
  );
  assert.equal(
    onTheWayApproved("4"),
    "Hi [Name], Pat from [Brand]. Running a little behind today (traffic / previous job ran over). Now expecting to be at [Address] around [Time]. Sorry for the wait!",
  );
  assert.equal(
    onTheWayApproved("5"),
    "Hi [Name], Pat from [Brand]. We're running ahead of schedule and can be at [Address] around [Time] if that suits. Just reply if you'd prefer the original time. Thanks!",
  );
  assert.equal(
    onTheWayApproved("6"),
    "Hi [Name], it's Pat from [Brand]. I'm here at [Address], out the front. Could you open up / come out when you get a sec? Thanks!",
  );
  assert.equal(
    onTheWayApproved("7"),
    "Hi [Name], it's Pat from [Brand]. I'm here at [Address] and I've knocked, but there's no answer. Please give me a call or text back when you can. Thanks!",
  );
  assert.equal(
    onTheWayApproved("8"),
    "Hi [Name], it's Pat from [Brand]. Heading over to [Address] to have a look and measure up for the quote, about [xx] mins away / there around [Time]. See you soon!",
  );
  assert.equal(
    onTheWayApproved("9"),
    "Hi [Name], Pat from [Brand]. Sorry, I've got a flat tyre / I've been called out to an urgent gas leak, so I can't make it to [Address] today. Would tomorrow / another day suit? Sorry again, and thanks for understanding.",
  );
  assert.equal(suggestTemplates("Quoting (Contacting Tenant)")[0]?.variant, "8");
  assert.equal(suggestTemplates("Quoting (Collect Key)")[0]?.id, "keys");
  assert.deepEqual(suggestTemplates("Bad Debt"), []);
  assert.equal(suggestTemplates("In Progress (Collect Key)", { vacant: true })[0]?.id, "keys");
  const materials = fillSmsTemplate(resolveOnTheWay("2", [0, 1]), { ...fields, mins: "30" });
  assert.equal(materials.includes(" / "), false);
  assert.match(materials, /grabbing materials/);
  assert.match(materials, /in about 30 mins/);
  assert.equal(fillSmsTemplate(resolveOnTheWay("3", [0]), { ...fields, mins: "1 hour" }), ["Hi Test Tenant,", "", "Pat from Emoro Building here. On my way to 12 Test Street now, about 1 hour away. See you soon!"].join("\n"));
  assert.equal(fillSmsTemplate(resolveOnTheWay("4", [1]), fields).includes("previous job ran over"), true);
});

test("a slash option that starts a sentence takes a capital", () => {
  const alone = fillSmsTemplate(resolveOnTheWay("2", [1, 0]), fields);
  assert.match(alone, /Emoro Building\. Finishing up another job first, then heading to you/);
  assert.equal(alone.includes("finishing up"), false);
  const midSentence = resolveOnTheWay("2", [0, 1]);
  assert.match(midSentence, /Should be there in about \[xx\] mins/);
  assert.equal(midSentence.includes("In about"), false);
  assert.equal(choiceAtSentenceStart("See you soon.", "should be there around [Time]"), "Should be there around [Time]");
  assert.equal(choiceAtSentenceStart("On my way now, ", "about [xx] mins away"), "about [xx] mins away");
  assert.equal(choiceAtSentenceStart("", "finishing up another job first"), "Finishing up another job first");
  assert.match(onTheWayApproved("2"), /\/ finishing up another job first/);
});

test("status mapping follows the approved list and stays quiet when there is no text", () => {
  assert.deepEqual(suggestTemplates("").map((item) => item.id), ["first-visit", "follow-up"]);
  assert.deepEqual(suggestTemplates("Quoting").map((item) => item.id), ["first-visit", "follow-up"]);
  assert.deepEqual(suggestTemplates("Contacting Tenant 1").map((item) => item.id), ["follow-up", "first-visit"]);
  assert.deepEqual(suggestTemplates("Contacting Tenant (Waiting)").map((item) => item.id), ["follow-up", "confirm"]);
  assert.deepEqual(suggestTemplates("Quote (Approved)").map((item) => item.id), ["confirm", "arrival", "reschedule"]);
  assert.deepEqual(suggestTemplates("Job Key Appointing"), [{ id: "keys", variant: "collect" }]);
  assert.deepEqual(suggestTemplates("In Progress", { vacant: true }), [{ id: "keys", variant: "collect" }]);
  assert.deepEqual(suggestTemplates("In Progress (Return Key)"), [{ id: "keys", variant: "return" }]);
  assert.deepEqual(suggestTemplates("Return Visit").map((item) => item.id), ["return-finish", "confirm", "reschedule"]);
  assert.deepEqual(suggestTemplates("In Progress (Purchase Material)").map((item) => item.id), ["return-finish", "confirm", "reschedule"]);
  assert.equal(suggestTemplates("Awaiting Approval")[0]?.id, "awaiting-approval");
  assert.deepEqual(suggestTemplates("Variation 1").map((item) => item.id), ["variation", "variation-tenant"]);
  assert.deepEqual(suggestTemplates("Variation 2").map((item) => item.id), ["variation", "variation-tenant"]);
  assert.equal(suggestTemplates("Aftercare")[0]?.id, "aftercare");
  for (const status of ["Draft", "Mark as Job Finish", "Invoicing", "Invoicing (Final)", "Complete", "Refund", "Overdued", "Cancelled", "Combined", "Bad Debt"]) {
    assert.deepEqual(suggestTemplates(status), [], status);
  }
  const defaults: Record<string, string> = {
    "Contacting Tenant 0": "first-visit",
    "Quoting (Contacting Tenant)": "on-the-way",
    "In Progress (Contacting Tenant)": "first-visit",
    "Aftercare (Contacting Tenant)": "first-visit",
    "Time Confirming": "follow-up",
    "Quoting (Time Confirming)": "on-the-way",
    "In Progress (Time Confirming)": "follow-up",
    "Aftercare (Time Confirming)": "follow-up",
    Scheduled: "confirm",
    "Quoting (Scheduled)": "on-the-way",
    "Aftercare (Scheduled)": "confirm",
    "In Progress (Scheduled)": "on-the-way",
    "Contacting Tenant (Waiting)": "follow-up",
    "Quoting (Collect Key)": "keys",
    "In Progress (Collect Key)": "keys",
    "In Progress (Waiting)": "follow-up",
    "In Progress (Customer Service)": "follow-up",
    "In Progress (Return Key)": "keys",
  };
  for (const [status, id] of Object.entries(defaults)) {
    assert.equal(suggestTemplates(status)[0]?.id, id, status);
  }
  assert.equal(
    fillSmsTemplate(suggestTemplates("Awaiting Approval").length ? "Hi [PM Name], just a reminder that we're waiting on approval for the work at [Address] before we can book it in. Happy to start as soon as you give us the go-ahead. Thanks, Pat – [Brand]" : "", fields),
    ["Hi Test PM,", "", "Just a reminder that we're waiting on approval for the work at 12 Test Street before we can book it in. Happy to start as soon as you give us the go-ahead. Thanks, Pat – Emoro Building"].join("\n"),
  );
});

test("a job search uses the test number and the slack link only opens Messages", () => {
  const jobs: SmsPick[] = [
    {
      id: "abc",
      business: "emoro",
      title: "TEST leak",
      address: "1 Test Street",
      status: "In Progress",
      vacant: false,
      tenantName: "Test Tenant",
      tenantPhone: "+61430016655",
      pmName: "Test PM",
      pmPhone: "+61390000000",
      brand: "Emoro Building",
    },
    {
      id: "def",
      business: "emporo",
      title: "Real job",
      address: "9 Other Street",
      status: "Quoting",
      vacant: false,
      tenantName: "Other",
      tenantPhone: "+61411111111",
      pmName: "Other PM",
      pmPhone: "",
      brand: "Emporo Plumbing",
    },
  ];
  assert.equal(searchSmsPicks(jobs, "t", true).length, 0);
  assert.equal(searchSmsPicks(jobs, "test street", false).length, 0);
  const found = searchSmsPicks(jobs, "test street", true);
  assert.equal(found.length, 1);
  assert.equal(found[0]?.tenantPhone, "+61430016655");
  assert.equal(searchSmsPicks(jobs, "other", false)[0]?.id, "def");
  assert.equal(findSmsPick(jobs, "ABC")?.id, "abc");
  const href = smsComposeHref("0430016655", "Hi Test Tenant, it's Pat.");
  assert.equal(href.startsWith("sms:+61430016655?&body="), true);
  assert.equal(href.includes("send"), false);
  const url = new URL("https://www.orosvc.com/sms?status=In%20Progress&name=Test&addr=1%20Test%20Street&brand=Emoro%20Building&to=0430016655");
  assert.equal(isSmsChooserUrl(url), true);
  assert.equal(isSmsChooserUrl(new URL("https://www.orosvc.com/sms?to=0430016655&body=Hi")), false);
  assert.equal(smsChooserFromParams(url.searchParams).address, "1 Test Street");
  const picker = readFileSync(new URL("../src/components/jobs/sms-picker.tsx", import.meta.url), "utf8");
  assert.match(picker, /Arrival time/);
  assert.match(picker, /Depart text/);
  assert.match(picker, /onTheWayVariants/);
  assert.equal(picker.includes("StatusSmsChooser"), false);
  const depart = readFileSync(new URL("../src/components/jobs/depart-screen.tsx", import.meta.url), "utf8");
  assert.match(depart, /\/sms\?job=/);
  assert.match(depart, /business=/);
});

test("a vacant checkbox on a Notion job becomes a key-collect SMS", () => {
  const jobId = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const contactId = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const title = (value: string) => ({ title: [{ plain_text: value }] });
  const picks = smsPicksFromPages({
    business: "emoro",
    jobs: [
      {
        id: jobId,
        properties: {
          Job: title("TEST tap"),
          Status: { select: { name: "Quoting" } },
          "Vacant Collect Keys": { checkbox: true },
          Contacts: { relation: [{ id: contactId }] },
          "Property Address (rollup)": { rollup: { array: [title("1 Test Street")] } },
        },
      },
    ],
    contacts: [
      {
        id: contactId,
        properties: {
          Name: title("Test Tenant"),
          Phone: { phone_number: "0430016655" },
          Select: { select: { name: "Tenant" } },
        },
      },
    ],
    customers: [],
    properties: [],
  });
  assert.equal(picks.length, 1);
  assert.equal(picks[0]?.vacant, true);
  assert.equal(picks[0]?.address, "1 Test Street");
  assert.equal(picks[0]?.tenantPhone, "+61430016655");
  assert.deepEqual(suggestTemplates(picks[0]?.status ?? "", { vacant: picks[0]?.vacant }), [{ id: "keys", variant: "collect" }]);
  const secondId = "cccccccccccccccccccccccccccccccc";
  const pair = smsPicksFromPages({
    business: "emoro",
    jobs: [
      {
        id: jobId,
        properties: {
          Job: title("Unit 2/17 Calvin Cr"),
          Status: { select: { name: "New Work Order" } },
          Contacts: { relation: [{ id: contactId }, { id: secondId }] },
          "Job Description": { rich_text: [{ plain_text: "Kitchen tap is dripping.\nDoor lock is loose." }] },
          "Property Address (rollup)": { rollup: { array: [title("Unit 2/17 Calvin Cr, Doncaster East")] } },
        },
      },
    ],
    contacts: [
      {
        id: contactId,
        properties: {
          Name: title("Siavash Jafari"),
          Phone: { phone_number: "+61452261820" },
          Select: { select: { name: "Tenant" } },
        },
      },
      {
        id: secondId,
        properties: {
          Name: title("Marzia Safarvandi"),
          Phone: { phone_number: "0430016655" },
          Select: { select: { name: "Tenant" } },
        },
      },
    ],
    customers: [],
    properties: [],
  });
  assert.deepEqual(pair[0]?.tenants, [
    { name: "Siavash Jafari", phone: "+61452261820" },
    { name: "Marzia Safarvandi", phone: "+61430016655" },
  ]);
  assert.equal(pair[0]?.description, "Kitchen tap is dripping.\nDoor lock is loose.");
  assert.equal(suggestTemplates("New Work Order", { quoteFirst: true })[0]?.id, "first-visit");
  assert.equal(suggestTemplates("In Progress", { quoteFirst: true })[0]?.variant, "8");
  assert.equal(suggestTemplates("In Progress")[0]?.variant, "1");
});
