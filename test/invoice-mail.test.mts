import assert from "node:assert/strict";
import test from "node:test";
import { buildInvoiceEmail, invoiceBodyHtml, invoiceFirstName, invoiceGalleryLine, invoiceGalleryMissing, invoiceGreetingName, invoiceMailDefaults, invoiceMailSubject, invoiceSentLabel, invoiceSentPhrase, invoiceSentSeen, invoiceShowsCompleteToggle, invoiceSignature, invoiceTestRecipient } from "@/lib/platform/billing/invoice-mail";
import { listJobInvoices } from "@/lib/platform/billing/invoice-doc";
import { deliverInvoiceEmail } from "@/lib/platform/billing/invoice-send";
import { latestVisitPhoto, visitPhotoUrl } from "@/lib/jobs-app/visit-photos";
import type { Query } from "@/lib/jobs/queries";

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
  assert.match(plain.text, /Kind regards,\nPatrick Z\n\n\n--/);
  assert.equal(plain.text.includes("Kind regards,\n\n"), false);
  assert.match(invoiceBodyHtml(plain.text, "emoro"), /Kind regards,<br>Patrick Z<\/p>/);
  assert.match(invoiceBodyHtml(plain.text, "emoro"), /margin:0 0 28px">Kind regards,<br>Patrick Z/);
  assert.match(plain.text, /Emoro Building Pty Ltd\nPhone: 0430 016 655/);
  assert.equal(plain.text.includes("Additional minor items"), false);
  assert.equal(plain.text.includes("Site photos"), false);
  assert.equal(plain.text.includes("photo gallery"), false);
  assert.equal(plain.text.includes("This is the latest version"), false);
  assert.equal(invoiceShowsCompleteToggle("deposit"), false);
  assert.equal(invoiceShowsCompleteToggle("stage1"), false);
  assert.equal(invoiceShowsCompleteToggle("final"), true);
  assert.equal(invoiceShowsCompleteToggle("stage2"), true);
  assert.equal(invoiceShowsCompleteToggle("general"), true);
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
  const deposit = buildInvoiceEmail({
    company: "emoro",
    variant: "complete",
    type: "deposit",
    greetingName: "Jean Tenant",
    address: "TEST 1 Test Street, Testville",
    date: "07/12/2026",
    ticks: invoiceMailDefaults("non-complete"),
  });
  assert.match(deposit.subject, /^Progress Invoice for Job /);
  assert.match(deposit.text, /initial deposit tax invoice/);
  assert.equal(deposit.text.includes("completed"), false);
  assert.equal(deposit.text.includes("All requested works"), false);
  const stage = buildInvoiceEmail({
    company: "emoro",
    variant: "complete",
    type: "stage1",
    greetingName: "Jean",
    address: "TEST 1 Test Street, Testville",
    date: "07/12/2026",
    ticks: invoiceMailDefaults("non-complete"),
  });
  assert.match(stage.subject, /^Stage 1 Tax Invoice for Job /);
  assert.match(stage.text, /works for this stage/);
  assert.match(stage.text, /Remaining works will follow/);
  assert.equal(stage.text.includes("All requested works have been completed"), false);
  const finalMail = buildInvoiceEmail({
    company: "emoro",
    variant: "complete",
    type: "final",
    greetingName: "Jean",
    address: "TEST 1 Test Street, Testville",
    date: "07/12/2026",
    ticks: invoiceMailDefaults("complete"),
  });
  assert.match(finalMail.text, /All requested works have been completed/);
  assert.match(finalMail.subject, /^Tax Invoice for Job /);
  for (const mail of [plain, open, deposit, stage, finalMail]) {
    assert.match(mail.text, /Kind regards,\nPatrick Z\n\n\n--/);
    assert.match(invoiceBodyHtml(mail.text, "emoro"), /margin:0 0 28px">Kind regards,<br>Patrick Z/);
  }
  assert.match(invoiceSignature("emporo"), /Emporo Plumbing Pty Ltd/);
  assert.equal(open.text.includes("The following items have been completed"), false);
});

test("a missing or placeholder property manager is greeted as Dear Team, and a real name stays", () => {
  const base = {
    company: "emoro" as const,
    variant: "complete" as const,
    address: "TEST 105 Status St",
    date: "13/12/2026",
    ticks: invoiceMailDefaults("complete"),
    type: "final",
  };
  for (const greetingName of ["", "   ", "Unknown", "unknown", "Unknow", "Unknown PM", "  unknown   pm  ", "Vacant", "N/A", "n/a"]) {
    assert.equal(invoiceGreetingName(greetingName), "Team", greetingName);
    assert.match(buildInvoiceEmail({ ...base, greetingName }).text, /^Dear Team,/);
  }
  assert.equal(invoiceGreetingName("Jane Smith"), "Jane");
  const named = buildInvoiceEmail({ ...base, greetingName: "Jane Smith" });
  const placeholder = buildInvoiceEmail({ ...base, greetingName: "Unknown PM" });
  assert.match(named.text, /^Dear Jane,/);
  assert.equal(placeholder.text.replace(/^Dear Team,/, "Dear Jane,"), named.text);
  for (const type of ["deposit", "stage1", "general"] as const) {
    const real = buildInvoiceEmail({ ...base, type, greetingName: "Jean Tenant" });
    const blank = buildInvoiceEmail({ ...base, type, greetingName: "Unknown PM" });
    assert.match(real.text, /^Dear Jean,/);
    assert.equal(blank.text.replace(/^Dear Team,/, "Dear Jean,"), real.text);
  }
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

test("the gallery line uses the visit photo folder, and a missing folder stays blank", () => {
  const folder = "https://drive.google.com/drive/folders/1XoSem-WrtG_uBk5_5_9xQm2BuVmOroVO";
  assert.equal(visitPhotoUrl({ Photos: { url: folder } }), folder);
  assert.equal(visitPhotoUrl({ Photos: { url: "" } }), "");
  assert.equal(latestVisitPhoto([
    { url: "https://drive.google.com/drive/folders/older", at: "2026-11-29T06:06:00.000Z" },
    { url: folder, at: "2026-12-07T00:02:00.000Z" },
    { url: "", at: "2026-12-07T02:00:00.000Z" },
  ]), folder);
  assert.equal(invoiceGalleryLine(folder), `You can access the full photo gallery via this link: ${folder}`);
  assert.equal(invoiceGalleryLine(""), "You can access the full photo gallery via this link:");
  assert.equal(invoiceMailDefaults("complete").gallery.on, false);
  assert.equal(invoiceGalleryMissing, "This job has no photo gallery yet.");
  const mailed = buildInvoiceEmail({
    company: "emoro",
    variant: "complete",
    greetingName: "Jean",
    address: "TEST 1 Test Street, Testville",
    date: "07/12/2026",
    ticks: { ...invoiceMailDefaults("complete"), gallery: { on: true, text: invoiceGalleryLine(folder) } },
  });
  assert.match(mailed.text, new RegExp(folder.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});

test("a sent invoice keeps its time when the database returns t", async () => {
  assert.equal(invoiceSentSeen("t"), true);
  assert.equal(invoiceSentLabel("2026-12-07T02:53:00.000Z"), "7 Dec 13:53");
  assert.equal(invoiceSentPhrase("2026-12-07T02:53:00.000Z"), "Sent 7 Dec 13:53");
  const query = (async () => [{
    id: "doc-1",
    number: "TEST_INV_S001",
    note: "TEST_INV_S001",
    sections: { pdfId: "pdf" },
    due_date: "2026-12-21",
    sent: "t",
    sent_at: "2026-12-07T02:53:00.000Z",
  }]) as Query;
  const rows = await listJobInvoices(query, "42691037-f9ca-8108-8198-eee20eec5c6a");
  assert.equal(rows[0]?.sent, true);
  assert.equal(rows[0]?.sentAt, "2026-12-07T02:53:00.000Z");
  assert.equal(invoiceSentPhrase(rows[0]?.sentAt), "Sent 7 Dec 13:53");
});
