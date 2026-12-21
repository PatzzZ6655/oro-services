import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { realBookingTapMessage } from "@/lib/job-status/book-slot";
import { scheduleSmsHref } from "@/lib/jobs-app/schedule-sms";

const testPhone = "0430016655";

test("a contacting-tenant text uses the test phone and a placeholder tenant is hidden", () => {
  const href = scheduleSmsHref({
    status: "Contacting Tenant 0",
    vacant: false,
    tenantName: "Test Tenant",
    tenantEmail: "zhuyubskl@gmail.com",
    tenantPhone: testPhone,
    pmName: "Pat",
    pmPhone: "",
    brand: "Emoro Building",
    address: "TEST 1 Test Street",
  });
  assert.match(href, /^\/sms\?/);
  assert.match(href, /status=Contacting\+Tenant\+0/);
  assert.match(href, /to=0430016655/);
  assert.equal(href.includes("0412"), false);
  const group = scheduleSmsHref({
    status: "New Work Order",
    vacant: false,
    tenantName: "Siavash Jafari",
    tenantEmail: "",
    tenantPhone: "+61452261820",
    pmName: "Barry Plant - Jane Gao",
    pmPhone: "",
    brand: "Emoro Building",
    address: "Unit 2/17 Calvin Cr, Doncaster East",
    jobId: "job-1",
    description: "Kitchen tap is dripping.",
    area: "inside",
    time: "quote",
    visits: "",
    tenants: [
      { name: "Siavash Jafari", phone: "+61452261820" },
      { name: "Marzia Safarvandi", phone: "0430016655" },
    ],
  });
  assert.match(group, /who=Siavash\+Jafari%7C%2B61452261820/);
  assert.match(group, /who=Marzia\+Safarvandi%7C0430016655/);
  assert.match(group, /time=quote/);
  assert.match(group, /job=job-1/);
  assert.equal(group.includes("Jane"), true);
  const hidden = scheduleSmsHref({
    status: "Contacting Tenant 0",
    vacant: false,
    tenantName: "Unknown tenant",
    tenantEmail: "unknown@gmail.com",
    tenantPhone: testPhone,
    pmName: "Pat",
    pmPhone: testPhone,
    brand: "Emoro Building",
    address: "TEST 1 Test Street",
  });
  assert.equal(hidden, "");
});

test("a vacant job texts the property manager and a real booking tap says it is off", () => {
  const href = scheduleSmsHref({
    status: "Quoting (Collect Key)",
    vacant: true,
    tenantName: "Vacant",
    tenantEmail: "",
    tenantPhone: "",
    pmName: "Pat",
    pmPhone: testPhone,
    brand: "Emoro Building",
    address: "TEST 1 Test Street",
  });
  assert.match(href, /vacant=1/);
  assert.match(href, /pmto=0430016655/);
  assert.equal(href.includes("sms:"), false);
  assert.equal(realBookingTapMessage, "Booking real jobs isn't switched on yet");
  const panel = readFileSync(new URL("../src/components/jobs/booking-panel.tsx", import.meta.url), "utf8");
  assert.match(panel, /realBookingTapMessage/);
  assert.match(panel, /aria-disabled=\{locked\}/);
  assert.equal(panel.includes(" disabled={locked}"), false);
  const screen = readFileSync(new URL("../src/components/jobs/schedule-screen.tsx", import.meta.url), "utf8");
  const steps = readFileSync(new URL("../src/components/jobs/next-step-card.tsx", import.meta.url), "utf8");
  assert.equal(screen.includes("💬 短信"), false);
  assert.match(steps, /item\.button \|\| item\.label/);
  assert.match(steps, /Text again/);
  const jobs = screen.slice(screen.indexOf(">Jobs<") - 180, screen.indexOf(">Jobs<"));
  assert.equal(/\bdisabled\b/.test(jobs), false);
});
