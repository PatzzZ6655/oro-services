import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { firstContactChooserHref, jobRecordHref, skipHidesTenantSms } from "@/lib/jobs-app/skip-continue";

test("skip continues to the job and the first-contact chooser, and hides tenant SMS for keys", () => {
  assert.equal(skipHidesTenantSms({ text: "TEST leak at 1 Test Street" }), false);
  assert.equal(skipHidesTenantSms({ vacant: true, text: "TEST leak" }), true);
  assert.equal(skipHidesTenantSms({ status: "Job Key Appointing" }), true);
  assert.equal(skipHidesTenantSms({ status: "In Progress (Collect Key)" }), true);
  assert.equal(skipHidesTenantSms({ status: "Contacting Tenant 0" }), false);
  assert.equal(skipHidesTenantSms({ text: "Property is vacant, collect keys" }), true);

  const sms = firstContactChooserHref({
    status: "Contacting Tenant 0",
    name: "Test Tenant",
    address: "1 Test Street",
    brand: "Emoro Building",
    phone: "0430016655",
    pmName: "Test PM",
    agency: "Test Agency",
  });
  assert.match(sms, /^\/sms\/choose\?/);
  assert.match(sms, /status=Contacting\+Tenant\+0/);
  assert.match(sms, /to=0430016655/);
  assert.equal(sms.includes("job="), false);
  assert.equal(jobRecordHref("emoro", "abc123"), "/jobs/job/abc123?business=emoro");
  assert.equal(jobRecordHref("emoro", ""), "");

  const screen = readFileSync(new URL("../src/components/jobs/new-screen.tsx", import.meta.url), "utf8");
  const panel = readFileSync(new URL("../src/components/jobs/skip-continue-screen.tsx", import.meta.url), "utf8");
  const webhook = readFileSync(new URL("../src/lib/jobs-app/webhooks.ts", import.meta.url), "utf8");
  assert.match(screen, /action,/);
  assert.match(screen, /finishIntro\("skip"\)/);
  assert.match(screen, /action: "load"/);
  assert.equal(screen.includes('action: "status"'), false);
  assert.equal(screen.includes("Intro Email"), false);
  assert.match(panel, /Send first-contact SMS/);
  assert.match(panel, /Open this job/);
  assert.match(panel, />\s*Done\s*</);
  assert.match(webhook, /mode: "sendIntroEmail"/);
  assert.equal(webhook.includes("skipIntro"), false);
});
