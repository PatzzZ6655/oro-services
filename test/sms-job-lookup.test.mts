import assert from "node:assert/strict";
import test from "node:test";
import { introBody } from "@/lib/jobs-app/intro-email";
import { firstContactChooserHref } from "@/lib/jobs-app/skip-continue";
import { tenantWorkDescription } from "@/lib/jobs-app/tenant-text";
import { platformSources } from "@/lib/platform/catalog";
import { smsChooserVisible } from "@/lib/sms-chooser";
import { findSmsPick, readSmsPickById } from "@/lib/sms-job-pick";
import { firstBookingSms } from "@/lib/sms-first-booking";
import type { FetchLike } from "@/lib/platform/notion";

const jobId = "43291037f9ca812aa160c198413b3d74";
const dashed = "43291037-f9ca-812a-a160-c198413b3d74";
const siavash = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const marzia = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const customer = "cccccccccccccccccccccccccccccccc";

function title(value: string) {
  return { title: [{ plain_text: value }] };
}

function page(id: string, properties: Record<string, unknown>, parent?: Record<string, unknown>) {
  return { id, properties, ...(parent ? { parent } : {}) };
}

const pages = new Map<string, unknown>([
  [jobId, page(dashed, {
    Job: title("Siavash_ Unit 2/17 Calvin Cr _quote"),
    Status: { select: { name: "New Work Order" } },
    "Job Description": { rich_text: [{ plain_text: "quote for failed items\nCreated by ORO Jobs from a screenshot - please verify" }] },
    "Property Address (rollup)": { rollup: { array: [title("Unit 2/17 Calvin Cr, Doncaster East")] } },
    Contacts: { relation: [{ id: siavash }, { id: marzia }] },
    Customer: { relation: [{ id: customer }] },
  }, { type: "data_source_id", data_source_id: platformSources.emoro.jobs })],
  [siavash, page(siavash, {
    Name: title("Siavash jafari"),
    Phone: { phone_number: "+61452261820" },
    Select: { select: { name: "Tenant" } },
  })],
  [marzia, page(marzia, {
    Name: title("Marzia Safarvandi"),
    Phone: { phone_number: "+61451091376" },
    Select: { select: { name: "Tenant" } },
  })],
  [customer, page(customer, { Customer: title("Barry Plant - Jane Gao") })],
]);

const fetchImpl: FetchLike = async (input) => {
  const id = String(input).split("/").pop()?.replace(/-/g, "") ?? "";
  const body = pages.get(id);
  if (!body) return new Response("missing", { status: 404 });
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
};

test("a native real job is read by page id when it is missing from the cached list", async () => {
  assert.equal(findSmsPick([], jobId), null);
  assert.equal(findSmsPick([], dashed), null);
  const pick = await readSmsPickById(jobId, "token", fetchImpl);
  const again = await readSmsPickById(dashed, "token", fetchImpl);
  assert.equal(pick?.id, jobId);
  assert.equal(again?.id, pick?.id);
  assert.equal(pick?.business, "emoro");
  assert.equal(pick?.address, "Unit 2/17 Calvin Cr, Doncaster East");
  assert.equal(pick?.status, "New Work Order");
  assert.deepEqual(pick?.tenants, [
    { name: "Siavash jafari", phone: "+61452261820" },
    { name: "Marzia Safarvandi", phone: "+61451091376" },
  ]);
  assert.equal(pick?.pmName, "Barry Plant - Jane Gao");
  assert.equal(pick?.description?.includes("screenshot"), false);
  assert.equal(pick?.description, "quote for failed items");
  assert.equal(smsChooserVisible(jobId, false), false);
  assert.equal(smsChooserVisible("", true), true);
});

test("the first booking text and the intro drop the screenshot note", () => {
  const stored = "quote for failed items\nCreated by ORO Jobs from a screenshot - please verify\nNotes: staff only";
  assert.equal(tenantWorkDescription(stored), "quote for failed items");
  const text = firstBookingSms({
    greetingName: "Siavash and Marzia",
    brand: "Emoro Building",
    address: "Unit 2/17 Calvin Cr, Doncaster East",
    agency: "Barry Plant - Jane Gao",
    description: stored,
    details: { area: "inside", time: "quote" },
  });
  assert.match(text, /^Hi Siavash and Marzia,\n\nPat from Emoro Building here\. We've got a work order from Barry Plant for Unit 2\/17 Calvin Cr, Doncaster East:/);
  assert.match(text, /quote for failed items/);
  assert.equal(text.includes("1. "), false);
  assert.equal(text.includes("screenshot"), false);
  assert.equal(text.includes("Jane"), false);
  assert.equal(text.includes("staff only"), false);
  const intro = introBody({
    business: "emoro",
    brand: "Emoro Building",
    address: "Unit 2/17 Calvin Cr, Doncaster East",
    pmAgency: "Barry Plant",
    desc: stored,
    tenants: [{ name: "Siavash jafari", email: "siavash@example.com" }],
  }, "Siavash");
  assert.match(intro, /quote for failed items/);
  assert.equal(intro.includes("screenshot"), false);
  const href = firstContactChooserHref({
    status: "New Work Order",
    name: "Siavash jafari",
    address: "Unit 2/17 Calvin Cr, Doncaster East",
    brand: "Emoro Building",
    phone: "+61452261820",
    jobId,
    business: "emoro",
    description: stored,
    tenants: [
      { name: "Siavash jafari", phone: "+61452261820" },
      { name: "Marzia Safarvandi", phone: "+61451091376" },
    ],
  });
  assert.match(href, /business=emoro/);
  assert.match(href, new RegExp(`job=${jobId}`));
  assert.match(href, /who=Marzia\+Safarvandi/);
  assert.equal(href.includes("screenshot"), false);
});
