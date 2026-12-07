import assert from "node:assert/strict";
import test from "node:test";
import { isDepartStyleTestJob, leaveShowsSmsPicker, testLeaveInstead, testLeaveNote, testLeaveResult, testWordDraftNote } from "@/lib/jobs-app/leave-test";

test("Depart-style TEST detection is the title, the address, or the test phone", () => {
  assert.equal(isDepartStyleTestJob({ title: "TEST 1 Test Street, Testville", address: "12 High St" }), true);
  assert.equal(isDepartStyleTestJob({ title: "Kitchen tap", address: "TEST 1 Test Street, Testville" }), true);
  assert.equal(isDepartStyleTestJob({ title: "Kitchen tap", address: "12 High St", phones: ["0430016655"] }), true);
  assert.equal(isDepartStyleTestJob({ title: "Kitchen tap", address: "12 High St", phones: ["0411222333"] }), false);
  assert.equal(isDepartStyleTestJob({ title: "Kitchen tap", address: "12 High St" }), false);
});

test("a TEST leave does not call Make and the screen can still open Create Tax Invoice", async () => {
  const form = new FormData();
  form.set("business", "emoro");
  form.set("jobId", "42691037-f9ca-8108-8198-eee20eec5c6a");
  form.set("outcome", "complete");
  let looked = false;
  const skipped = await testLeaveInstead(form, async () => {
    looked = true;
    return { title: "TEST 1 Test Street, Testville", address: "TEST 1 Test Street, Testville", phones: [] };
  });
  assert.equal(looked, true);
  assert.equal(skipped?.ok, true);
  assert.equal(skipped?.outcome, "complete");
  assert.equal(skipped?.summary, testLeaveNote);
  assert.equal(skipped?.pmEmailedTo, "");
  assert.deepEqual(skipped?.contacts, []);
  assert.equal(skipped?.sms, "");
  assert.equal(skipped?.testLeave, true);
  assert.equal(leaveShowsSmsPicker(skipped ?? testLeaveResult({ business: "emoro", outcome: "complete", title: "", address: "" })), false);
  assert.equal(leaveShowsSmsPicker({ hidePersonalSms: false }), true);
  assert.equal(leaveShowsSmsPicker({ hidePersonalSms: true }), false);
  const real = await testLeaveInstead(form, async () => ({ title: "Kitchen tap", address: "12 High St", phones: ["0411222333"] }));
  assert.equal(real, null);
  const unknown = await testLeaveInstead(form, async () => null);
  assert.equal(unknown, null);
});

test("Generate Word is refused for a TEST job before Make", () => {
  assert.equal(isDepartStyleTestJob({ title: "Pat", address: "TEST 1 Test Street, Testville" }), true);
  assert.equal(testWordDraftNote, "TEST job: Word draft not generated, Make not called");
  assert.equal(isDepartStyleTestJob({ title: "Pat", address: "12 High St", phones: [] }), false);
});
