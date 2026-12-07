import assert from "node:assert/strict";
import test from "node:test";
import { buildInvoiceEmail, invoiceFirstName, invoiceMailDefaults, invoiceMailSubject, invoiceSignature, invoiceTestRecipient } from "@/lib/platform/billing/invoice-mail";
import { deliverInvoiceEmail } from "@/lib/platform/billing/invoice-send";

const pdf = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d]);

test("the tax invoice email keeps the fixed lines and leaves unticked modules out", () => {
  assert.equal(invoiceFirstName("Jean Tenant"), "Jean");
  assert.equal(invoiceMailSubject({ address: "TEST 1 Test Street, Testville", date: "07/12/2026", company: "Emoro Building" }), "Tax Invoice for Job TEST 1 Test Street, Testville_07/12/2026_Emoro Building");
  const ticks = invoiceMailDefaults("complete");
  assert.equal(Object.values(ticks).every((item) => item.on === false), true);
  const plain = buildInvoiceEmail({
    company: "emoro",
    variant: "complete",
    greetingName: "Jean Tenant",
    address: "TEST 1 Test Street, Testville",
    date: "07/12/2026",
    ticks,
  });
  assert.equal(plain.to, invoiceTestRecipient);
  assert.match(plain.text, /^Dear Jean,/);
  assert.match(plain.text, /Please find attached our tax invoice for the above-mentioned works\./);
  assert.match(plain.text, /All requested works have been completed\./);
  assert.match(plain.text, /Should you require any further information or if you feel anything needs amendment/);
  assert.match(plain.text, /Kind regards,\nPatrick Z/);
  assert.match(plain.text, /Emoro Building Pty Ltd\nPhone: 0489 181 188/);
  assert.equal(plain.text.includes("Additional minor items"), false);
  assert.equal(plain.text.includes("Site photos"), false);
  assert.equal(plain.text.includes("photo gallery"), false);
  assert.equal(plain.text.includes("This is the latest version"), false);
  ticks.additional.on = true;
  ticks.photos.on = true;
  const withModules = buildInvoiceEmail({ ...plain && {
    company: "emoro",
    variant: "complete",
    greetingName: "Jean",
    address: "TEST 1 Test Street, Testville",
    date: "07/12/2026",
    ticks,
  } });
  assert.match(withModules.text, /Additional minor items carried out are detailed in the attached invoice\./);
  assert.match(withModules.text, /Site photos have also been included for your reference\./);
  const open = buildInvoiceEmail({
    company: "emporo",
    variant: "non-complete",
    greetingName: "Sam",
    address: "12 Hill Court",
    date: "07/12/2026",
    ticks: invoiceMailDefaults("non-complete"),
  });
  assert.match(open.text, /not all requested works were able to be completed/);
  assert.match(open.text, /We will contact you\/tenant shortly/);
  assert.match(open.subject, /_Emporo Plumbing$/);
  assert.match(invoiceSignature("emporo"), /Emporo Plumbing Pty Ltd/);
  assert.equal(open.text.includes("The following items have been completed"), false);
});

test("a real job is not emailed, and a TEST send goes to the test inbox once", async () => {
  const calls: string[] = [];
  const blocked = await deliverInvoiceEmail({
    testJob: false,
    confirm: true,
    alreadySent: false,
    subject: "Tax Invoice",
    text: "Dear Jean,",
    pdf,
    filename: "TEST_INV_S002.pdf",
    send: async () => { calls.push("sent"); return true; },
  });
  assert.equal(blocked.sent, false);
  assert.match(blocked.message, /Real-job/);
  const unconfirmed = await deliverInvoiceEmail({
    testJob: true,
    confirm: false,
    alreadySent: false,
    subject: "Tax Invoice",
    text: "Dear Jean,",
    pdf,
    filename: "TEST_INV_S002.pdf",
    send: async () => { calls.push("sent"); return true; },
  });
  assert.equal(unconfirmed.sent, false);
  const sent = await deliverInvoiceEmail({
    testJob: true,
    confirm: true,
    alreadySent: false,
    subject: "Tax Invoice for Job TEST_07/12/2026_Emoro Building",
    text: "Dear Jean,\n\nPlease find attached our tax invoice for the above-mentioned works.",
    pdf,
    filename: "TEST_INV_S002.pdf",
    send: async (message) => {
      calls.push(message.to);
      assert.equal(message.to, invoiceTestRecipient);
      assert.equal(message.attachments[0]?.filename, "TEST_INV_S002.pdf");
      assert.equal(message.attachments[0]?.contentType, "application/pdf");
      return true;
    },
  });
  assert.equal(sent.sent, true);
  assert.equal(sent.to, invoiceTestRecipient);
  const again = await deliverInvoiceEmail({
    testJob: true,
    confirm: true,
    alreadySent: true,
    subject: "Tax Invoice",
    text: "Dear Jean,",
    pdf,
    filename: "TEST_INV_S002.pdf",
    send: async () => { calls.push("again"); return true; },
  });
  assert.equal(again.sent, false);
  assert.deepEqual(calls, [invoiceTestRecipient]);
});
