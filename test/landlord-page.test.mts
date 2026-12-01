import assert from "node:assert/strict";
import test from "node:test";
import { landlordChaseSms } from "@/lib/job-status/copy";
import { chasePageToken, testChasePhone } from "@/lib/job-status/chase";
import { landlordStartStatus, planLandlordStart } from "@/lib/job-status/landlord";
import { SMS_GEMINI_MODEL, extractLandlordCard, readLandlordCard } from "@/lib/sms-reply";

const secret = "chase-secret-value";

test("a landlord card is read by flash-lite and the chase wording stays as written", async () => {
  const card = readLandlordCard({
    candidates: [{ content: { parts: [{ text: '{"name":"TEST Landlord","phone":"0430016655","email":"owner@example.com"}' }] } }],
  });
  assert.equal(card.name, "TEST Landlord");
  assert.equal(card.phone, testChasePhone);
  assert.equal(card.email, "owner@example.com");
  const previous = process.env.GEMINI_SMS_API_KEY;
  process.env.GEMINI_SMS_API_KEY = "test-key";
  let called = "";
  const read = await extractLandlordCard(
    { mimeType: "image/jpeg", data: "dGVzdA==" },
    (async (input: RequestInfo | URL) => {
      called = String(input);
      return Response.json({ candidates: [{ content: { parts: [{ text: '{"name":"TEST Landlord","phone":"0430016655","email":""}' }] } }] });
    }) as typeof fetch,
  );
  assert.equal(read.ok, true);
  if (read.ok) assert.equal(read.card.phone, testChasePhone);
  if (previous === undefined) delete process.env.GEMINI_SMS_API_KEY;
  else process.env.GEMINI_SMS_API_KEY = previous;
  assert.equal(called, `https://generativelanguage.googleapis.com/v1beta/models/${SMS_GEMINI_MODEL}:generateContent`);
  assert.equal(SMS_GEMINI_MODEL, "gemini-3.5-flash-lite");
  const sms = landlordChaseSms(1, { name: "TEST Landlord", brand: "Emoro Building", address: "TEST 1 Test Street", agency: "Stone Core" });
  assert.equal(sms, "Hi TEST Landlord, it's Pat from Emoro Building. Stone Core asked us to get in touch about the work at TEST 1 Test Street. When would be a convenient time for us to come by? No rush at all. Thanks.");
});

test("saving a landlord starts the chase and only inserts the photo", () => {
  const missing = planLandlordStart({ chaseId: "ab".repeat(8), jobId: "job-1", name: "", phone: testChasePhone, email: "", brand: "Emoro Building", address: "TEST 1 Test Street" });
  assert.equal(missing.ok, false);
  const noPhone = planLandlordStart({ chaseId: "ab".repeat(8), jobId: "job-1", name: "TEST Landlord", phone: " ", email: "owner@example.com", brand: "Emoro Building", address: "TEST 1 Test Street" });
  assert.equal(noPhone.ok, false);
  const plan = planLandlordStart({
    chaseId: "ab".repeat(8),
    jobId: "job-1",
    name: "TEST Landlord",
    phone: testChasePhone,
    email: "",
    brand: "Emoro Building",
    address: "TEST 1 Test Street",
    photoId: "cd".repeat(8),
    photo: { mimeType: "image/jpeg", data: "dGVzdA==" },
  });
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.equal(plan.status, landlordStartStatus);
  assert.equal(plan.sends, false);
  assert.equal(plan.writesNotion, false);
  assert.equal(plan.email, "");
  assert.match(plan.sms, /TEST Landlord/);
  assert.match(plan.photo?.text ?? "", /^INSERT INTO platform\.job_files/);
  assert.equal(/DELETE|UPDATE/i.test(plan.photo?.text ?? ""), false);
  assert.match(plan.chase.text, /flow = 'landlord'/);
  assert.equal(plan.chase.params.includes(testChasePhone), true);
  assert.equal(plan.chase.params.includes(landlordStartStatus), true);
  const token = chasePageToken({ jobId: "job-1", chaseId: "ab".repeat(8), kind: "landlord", step: 1 }, secret, Date.now() + 60_000);
  assert.equal(token.includes("."), true);
});
