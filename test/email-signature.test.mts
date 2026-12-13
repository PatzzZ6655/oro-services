import assert from "node:assert/strict";
import test from "node:test";
import { emailBodyHtml, emailSignatureHtml, stripTextSignature } from "@/lib/email-signature";
import { introBody, introBodyToHtml } from "@/lib/jobs-app/intro-email";
import { buildInvoiceEmail } from "@/lib/platform/billing/invoice-mail";
import { reminderEmail } from "@/lib/platform/billing/invoice-reminder";

const emoroLogo = "https://ci3.googleusercontent.com/mail-sig/AIorK4xQZ-E128dy4fxl_1_qU8TX6UdPtfnLXHjBjav4OWxFDBFnGtF1UqePJ3fASbR7GV37n9kJjG-cDDa4";
const emporoLogo = "https://ci3.googleusercontent.com/mail-sig/AIorK4zVoe0BfUVqJ-UTEhHYTCf7Z40s7zqzI1s3YsT3rFEZnStOfjO2-2Q21LcnAT6u8R6Y1S0_WDEFXLpq";

test("the logo table matches the Gmail signature and does not use the site gif", () => {
  const emoro = emailSignatureHtml("emoro");
  const emporo = emailSignatureHtml("emporo");
  assert.match(emoro, new RegExp(`src="${emoroLogo}"`));
  assert.match(emporo, new RegExp(`src="${emporoLogo}"`));
  assert.equal(emoro.includes("orosvc.com/email"), false);
  assert.equal(emporo.includes("orosvc.com/email"), false);
  assert.match(emoro, /alt="Emoro Building logo"/);
  assert.match(emoro, /Emoro Building Pty Ltd/);
  assert.match(emoro, /mailto:info\.emoro@orosvc\.com/);
  assert.match(emoro, /ABN 36 695 596 019/);
  assert.match(emoro, /tel:\+61430016655/);
  assert.match(emporo, /alt="Emporo Plumbing logo"/);
  assert.match(emporo, /mailto:info\.emporo@orosvc\.com/);
  assert.match(emporo, /ABN 63 695 532 944/);
  assert.match(emporo, /border-right:1px solid rgb\(30,64,175\)/);
});

test("plain text keeps its signature and the html replaces that block", () => {
  const invoice = buildInvoiceEmail({
    company: "emoro",
    variant: "complete",
    greetingName: "Jane",
    address: "1 Test Street",
    date: "07/12/2026",
    ticks: {
      additional: { on: false, text: "" },
      photos: { on: false, text: "" },
      issues: { on: false, text: "" },
      custom: { on: false, text: "" },
      completed: { on: false, text: "" },
      outstanding: { on: false, text: "" },
      gallery: { on: false, text: "" },
    },
  });
  assert.match(invoice.text, /Kind regards,\nPatrick Z\n\n\n--/);
  assert.match(invoice.text, /Phone: 0430 016 655/);
  const html = emailBodyHtml(invoice.text, "emoro");
  assert.match(html, /Kind regards,/);
  assert.match(html, /Patrick Z/);
  assert.equal(html.includes("Phone: 0430 016 655"), false);
  assert.match(html, /0430 016 655/);
  assert.match(html, new RegExp(emoroLogo));
  const reminder = reminderEmail({ business: "emporo", number: "TEST_INV_S001", address: "TEST 1 Test Street" });
  assert.match(reminder.text, /^Dear Team,/);
  assert.equal(reminder.text.includes("Dear Jean"), false);
  const reminderHtml = emailBodyHtml(reminder.text, "emporo");
  assert.match(reminderHtml, /Dear Team,/);
  assert.match(reminderHtml, /Kind regards,<br>Emporo Plumbing/);
  assert.match(reminderHtml, new RegExp(emporoLogo));
});

test("an intro keeps Kind regards and drops the text phone block from the html", () => {
  const plain = introBody({
    business: "emoro",
    brand: "Emoro Building",
    address: "1 Test Street",
    pmAgency: "",
    desc: "TEST leak",
    tenants: [{ name: "Test Tenant", email: "zhuyubskl@gmail.com" }],
  }, "Test Tenant");
  assert.match(plain, /P {2}0430 016 655/);
  assert.equal(stripTextSignature(plain).includes("P  0430"), false);
  assert.match(stripTextSignature(plain), /Kind regards,\nEmoro Building$/);
  const html = introBodyToHtml(plain, "emoro");
  assert.match(html, /Kind regards,<br>Emoro Building/);
  assert.equal(html.includes("P  0430 016 655"), false);
  assert.match(html, new RegExp(emoroLogo));
});
