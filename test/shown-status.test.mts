import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { scheduleHref, schedulePanelOffer } from "@/lib/job-status/booking-plan";
import { stageLine } from "@/lib/job-status/stage";
import { statusShown } from "@/lib/job-status/shown-status";
import { loadJob, notionOptionName } from "@/lib/jobs-app/job-record";
import { jobCopyPrefill } from "@/lib/jobs-app/job-copy";
import { tenantsAfterCapture } from "@/lib/jobs-app/new-job-text";
import { chooseTenantMatch, tenantNameKey } from "@/lib/platform/native-job/plan";

test("a blank Notion status reads as New, and the saved status replaces it", () => {
  assert.equal(stageLine(""), "New");
  assert.equal(stageLine("New Work Order"), "New");
  assert.equal(notionOptionName({ select: null, status: { name: "Contacting Tenant 1" } }), "Contacting Tenant 1");
  assert.equal(notionOptionName({ select: { name: "Contacting Tenant 1" } }), "Contacting Tenant 1");
  const saved = { from: "New Work Order", to: "Contacting Tenant 1" };
  assert.equal(statusShown("New Work Order", saved), "Contacting Tenant 1");
  assert.equal(statusShown("", saved), "Contacting Tenant 1");
  assert.equal(statusShown("Contacting Tenant 1", saved), "Contacting Tenant 1");
  assert.equal(statusShown("Contacting Tenant 0", saved), "Contacting Tenant 0");
  assert.equal(statusShown("In Progress", saved), "In Progress");
  assert.equal(stageLine(statusShown("New Work Order", saved)), "Booking · 1");
  assert.notEqual(stageLine(statusShown("New Work Order", saved)), "New");
});

test("the job page reads a status property the same way as a select", async () => {
  const previous = process.env.NOTION_TOKEN;
  process.env.NOTION_TOKEN = "test-token";
  const jobId = "43591037f9ca81cb8ef7db90105f3ff4";
  try {
    const loaded = await loadJob("emoro", jobId, async (url) => {
      if (url.includes(`/pages/${jobId}`)) {
        return new Response(JSON.stringify({
          id: jobId,
          properties: {
            Job: { title: [{ plain_text: "TEST 106" }] },
            Status: { status: { name: "Contacting Tenant 1" } },
            "Property Address (rollup)": { rollup: { array: [{ title: [{ plain_text: "TEST 106 Status Jump St" }] }] } },
            Contacts: { relation: [] },
          },
        }), { status: 200 });
      }
      if (url.includes("/query")) return new Response(JSON.stringify({ results: [] }), { status: 200 });
      return new Response("missing", { status: 404 });
    });
    assert.equal(loaded.ok, true);
    if (!loaded.ok) return;
    assert.equal(loaded.job.status, "Contacting Tenant 1");
    assert.equal(stageLine(loaded.job.status), "Booking · 1");
  } finally {
    if (previous === undefined) delete process.env.NOTION_TOKEN;
    else process.env.NOTION_TOKEN = previous;
  }
});

test("the list panel opens Schedule, and Complete or Closed with no time stays off it", () => {
  assert.equal(schedulePanelOffer("New Work Order", ""), "book");
  assert.equal(schedulePanelOffer("In Progress", "2026-12-13T09:00"), "change");
  assert.equal(schedulePanelOffer("Complete", ""), "");
  assert.equal(schedulePanelOffer("Cancelled", ""), "");
  assert.equal(schedulePanelOffer("Aftercare (Contacting Tenant)", ""), "book");
  assert.equal(schedulePanelOffer("Complete", "2026-12-13"), "change");
  assert.equal(scheduleHref("43591037f9ca81cb8ef7db90105f3ff4", "emoro"), "/jobs/schedule?job=43591037f9ca81cb8ef7db90105f3ff4&business=emoro");
  const board = readFileSync(new URL("../src/components/jobs/desk-board.tsx", import.meta.url), "utf8");
  assert.equal(board.includes("scheduleHref"), true);
  assert.equal(board.includes("deskBookLabel"), true);
  assert.equal(board.includes("约时间"), false);
  const schedule = board.slice(board.indexOf(">Schedule</h3>"), board.indexOf('title="Keys"'));
  assert.equal(schedule.includes("<ScheduleLink"), true);
  const link = board.slice(board.indexOf("function ScheduleLink"), board.indexOf("function Schedule("));
  assert.equal(link.includes("target=\"_blank\""), true);
  assert.equal(link.includes("rel=\"noopener noreferrer\""), true);
  assert.equal(board.includes("deskSchedule"), false);
  assert.equal(link.includes("ActionHint"), false);
});

test("copying a job fills people and address, and leaves the work blank", () => {
  const prefill = jobCopyPrefill({
    business: "emoro",
    address: "TEST 106 Status Jump St",
    customer: "Harbour Property",
    pmEmail: "jobs@harbour.example",
    vacant: true,
    keyPickupDate: "",
    contacts: [
      { role: "tenant", name: "Pat Test", phone: "0430016655", email: "zhuyubskl@gmail.com" },
      { role: "tenant", name: "Sam", phone: "0400000002", email: "" },
      { role: "owner", name: "Owner", phone: "0400000003", email: "" },
    ],
  });
  assert.equal(prefill.address, "TEST 106 Status Jump St");
  assert.equal(prefill.pmAgency, "Harbour Property");
  assert.equal(prefill.pmEmail, "jobs@harbour.example");
  assert.equal(prefill.vacant, true);
  assert.deepEqual(prefill.tenants.map((row) => row.name), ["Pat Test", "Sam"]);
  assert.equal("description" in prefill, false);
  assert.equal(prefill.tenants[0]?.email, "zhuyubskl@gmail.com");
  const kept = tenantsAfterCapture(prefill.tenants, "Pat Test", "0430016655");
  assert.equal(kept.length, 2);
  assert.equal(kept[0]?.email, "zhuyubskl@gmail.com");
  assert.equal(tenantsAfterCapture([{ name: "", phone: "", email: "" }], "Ada", "0400").length, 1);
  const board = readFileSync(new URL("../src/components/jobs/desk-board.tsx", import.meta.url), "utf8");
  const desk = readFileSync(new URL("../src/components/jobs/desk-list.tsx", import.meta.url), "utf8");
  assert.match(board, /\/jobs\/new\?from=/);
  assert.match(desk, /\/jobs\/new\?from=/);
  assert.equal(board.includes("用这单建新工单"), false);
  assert.equal(desk.includes("用这单建新工单"), false);
  const form = readFileSync(new URL("../src/components/jobs/new-screen.tsx", import.meta.url), "utf8");
  const route = readFileSync(new URL("../src/app/jobs/api/job/route.ts", import.meta.url), "utf8");
  assert.equal(form.includes("copyPrefill"), true);
  assert.equal(route.includes("copyPrefill"), true);
  assert.equal(form.includes("setDescription(\"\")"), true);
  assert.equal(form.includes("setLinkChoice(\"new\")"), true);
  assert.equal(form.includes("linkOnly"), true);
  assert.equal(form.includes("独立一单"), false);
  assert.equal(form.includes("挂在原单下面"), false);
});

test("Pat Test is not the existing contact TEST Pat, and that contact is not renamed", () => {
  assert.equal(tenantNameKey("TEST Pat"), "pat");
  assert.equal(tenantNameKey("Pat"), "pat");
  assert.equal(tenantNameKey("Pat Test"), "pat test");
  assert.equal(chooseTenantMatch([{ title: "TEST Pat" }], "Pat")?.title, "TEST Pat");
  assert.equal(chooseTenantMatch([{ title: "TEST Pat" }], "Pat Test"), null);
  const create = readFileSync(new URL("../src/lib/platform/native-job/create.ts", import.meta.url), "utf8");
  const reuse = create.slice(create.indexOf("} else if (tenant.email"), create.indexOf("if (!page)"));
  assert.equal(reuse.includes("Name"), false);
  assert.equal(create.includes("keptTypedName"), true);
  const route = readFileSync(new URL("../src/app/jobs/api/job/route.ts", import.meta.url), "utf8");
  assert.equal(route.includes("statusShown"), true);
  assert.equal(route.includes("rememberStatus"), true);
});
