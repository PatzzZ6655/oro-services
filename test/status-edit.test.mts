import assert from "node:assert/strict";
import test from "node:test";
import { commitStatusEdit, exactStatus, mainChoices, notionStatusBody, planStatusEdit, statusEditEnabled, subChoices } from "@/lib/job-status/edit";
import { testJobPhone } from "@/lib/platform/test-job";

const jobId = "e2a99c4d87e94f3da99f35d777781c32";
const on = { STATUS_EDIT_ENABLED: "1", PLATFORM_TEST_ONLY_JOBS: "1" };

test("only an exact mapped option for that company is accepted", () => {
  assert.equal(statusEditEnabled({}), false);
  assert.equal(statusEditEnabled({ STATUS_EDIT_ENABLED: "1" }), true);
  assert.equal(exactStatus("emoro", "Quoting (Collect Key)"), "Quoting (Collect Key)");
  assert.equal(exactStatus("emporo", "Quoting (Collect Key)"), "Quoting (Collect Key)");
  assert.equal(exactStatus("emoro", "Collect Key"), null);
  assert.equal(exactStatus("emoro", "new work order"), null);
  assert.equal(exactStatus("emporo", "Combined"), "Combined");
  assert.equal(exactStatus("emoro", "Combined"), null);
  assert.equal(exactStatus("emoro", "Refund"), "Refund");
  assert.equal(exactStatus("emporo", "Refund"), null);
  assert.equal(subChoices("emoro", "quoting").includes("Quoting (Collect Key)"), true);
  assert.equal(subChoices("emporo", "quoting").includes("Quoting (Collect Key)"), true);
  assert.equal(subChoices("emoro", "quoting").every((label) => label !== "Collect Key"), true);
  assert.equal(mainChoices("emoro").some((item) => item.label === "报价 Quoting"), true);
  const planned = planStatusEdit({ business: "emoro", jobId, from: "New Work Order", to: "In Progress (Collect Key)", phone: testJobPhone, env: on });
  assert.equal(planned.ok, true);
  if (!planned.ok) return;
  assert.deepEqual(notionStatusBody(planned.label), { properties: { Status: { select: { name: "In Progress (Collect Key)" } } } });
});

test("a Notion failure does not ask the platform to change", async () => {
  let platform = false;
  const result = await commitStatusEdit({
    business: "emoro",
    jobId,
    from: "New Work Order",
    to: "In Progress",
    phone: testJobPhone,
    env: on,
  }, {
    ready: async () => ({ ok: true }),
    writeNotion: async () => ({ ok: false, message: "Notion rejected the status." }),
    writePlatform: async () => {
      platform = true;
      return { ok: true, message: "saved" };
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.notion, false);
  assert.equal(result.platform, false);
  assert.equal(platform, false);
  assert.match(result.message, /Notion rejected/);
});

test("the test guard blocks every job except the TEST mobile", async () => {
  const blocked = planStatusEdit({ business: "emoro", jobId, from: "Draft", to: "New Work Order", phone: "0400111222", env: on });
  assert.equal(blocked.ok, false);
  if (blocked.ok) return;
  assert.match(blocked.message, /TEST job/);
  const allowed = planStatusEdit({ business: "emoro", jobId, from: "Draft", to: "New Work Order", phone: testJobPhone, env: on });
  assert.equal(allowed.ok, true);
  const guardOff = planStatusEdit({
    business: "emoro",
    jobId,
    from: "Draft",
    to: "New Work Order",
    phone: "0400111222",
    env: { STATUS_EDIT_ENABLED: "1", PLATFORM_TEST_ONLY_JOBS: "0" },
  });
  assert.equal(guardOff.ok, true);
  const off = planStatusEdit({ business: "emoro", jobId, from: "Draft", to: "New Work Order", phone: testJobPhone, env: { PLATFORM_TEST_ONLY_JOBS: "0" } });
  assert.equal(off.ok, false);
  const bookingBlocked = planStatusEdit({ business: "emoro", jobId, from: "Contacting Tenant 1", to: "Scheduled", phone: "0400111222", env: on, booking: true });
  assert.equal(bookingBlocked.ok, false);
  const bookingOpen = planStatusEdit({
    business: "emoro",
    jobId,
    from: "Contacting Tenant 1",
    to: "Scheduled",
    phone: "0400111222",
    env: { ...on, PLATFORM_REAL_CALENDAR: "1" },
    booking: true,
  });
  assert.equal(bookingOpen.ok, true);
  const deskStillBlocked = planStatusEdit({
    business: "emoro",
    jobId,
    from: "Draft",
    to: "New Work Order",
    phone: "0400111222",
    env: { ...on, PLATFORM_REAL_CALENDAR: "1" },
  });
  assert.equal(deskStillBlocked.ok, false);
  let notion = false;
  const skipped = await commitStatusEdit({
    business: "emoro",
    jobId,
    from: "Draft",
    to: "New Work Order",
    phone: "0400111222",
    env: on,
  }, {
    ready: async () => ({ ok: true }),
    writeNotion: async () => {
      notion = true;
      return { ok: true, message: "saved" };
    },
    writePlatform: async () => ({ ok: true, message: "saved" }),
  });
  assert.equal(skipped.ok, false);
  assert.equal(notion, false);
});
