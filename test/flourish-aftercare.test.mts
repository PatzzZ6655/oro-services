import assert from "node:assert/strict";
import test from "node:test";
import { aftercareDates } from "@/lib/platform/fields";
import {
  aftercareApprovedFolder,
  aftercareExpireAllowed,
  aftercareExpireProperties,
  aftercareQuoteMoveAllowed,
  aftercareQuoteRecentFolder,
  aftercareRealInbox,
  aftercareReminderLetter,
  aftercareReminderOpen,
  aftercareRunOpen,
  aftercareTestInbox,
  realAftercareEmailEnabled,
  realAftercareRunEnabled,
  realVariationFileEnabled,
  variationFileOpen,
  aftercareTicketDocField,
  aftercareTicketDocProperties,
  aftercareTicketMovedField,
  aftercareTicketPdfField,
  aftercareTicketPdfProperties,
  aftercareTicketUrlField,
  nativeAftercareRunEnabled,
  nativeVariationFileEnabled,
  warrantyStartForReminder,
} from "@/lib/platform/drive/aftercare-actions";
import { flourishDay, flourishDocProperties, flourishMoney, flourishOpen, flourishReplacements, nativeFlourishEnabled, realFlourishEnabled } from "@/lib/platform/drive/flourish-quote";
import { recentQuoteFolder } from "@/lib/platform/drive/quote-pdf";

test("Flourish stays off, uses bracket tokens, and sets Quote Created", () => {
  assert.equal(nativeFlourishEnabled({}), false);
  assert.equal(realFlourishEnabled({}), false);
  assert.equal(flourishOpen({ testJob: true, business: "emoro", env: { PLATFORM_NATIVE_FLOURISH_QUOTE: "1" } }), true);
  assert.equal(flourishOpen({ testJob: false, business: "emoro", env: { PLATFORM_NATIVE_FLOURISH_QUOTE: "1" } }), false);
  assert.equal(flourishOpen({ testJob: false, business: "emporo", env: { PLATFORM_NATIVE_FLOURISH_QUOTE: "1", PLATFORM_REAL_FLOURISH_QUOTE: "1" } }), false);
  assert.equal(flourishOpen({ testJob: false, business: "emoro", env: { PLATFORM_NATIVE_FLOURISH_QUOTE: "1", PLATFORM_REAL_FLOURISH_QUOTE: "1" } }), true);
  assert.equal(flourishDay("2026-12-13"), "13/12/2026");
  assert.deepEqual(flourishMoney("100"), { subtotal: "100.00", gst: "10.00", total: "110.00" });
  const rows = flourishReplacements({ attention: "Agency", address: "TEST 97 Invoice Test St", quoteId: "TEST_Q_S100", issueDate: "2026-12-13", validUntil: "2027-01-12", amountEx: "100", note: "note" });
  assert.equal(rows.find((row) => row.oldText === "[[attention]]")?.newText, "Agency");
  assert.equal(rows.find((row) => row.oldText === "[[issue_date]]")?.newText, "13/12/2026");
  assert.equal(rows.find((row) => row.oldText === "[[item_2_heading]]")?.newText, "");
  assert.equal((flourishDocProperties("doc-1").Status as { select: { name: string } }).select.name, "Quote Created");
  assert.equal((flourishDocProperties("doc-1")["URL (Quote)"] as { url: string }).url, "https://docs.google.com/document/d/doc-1");
});

test("aftercare filing, expiry, and the 14-day letter stay off until the flag", () => {
  assert.equal(nativeAftercareRunEnabled({}), false);
  assert.equal(realAftercareRunEnabled({}), false);
  assert.equal(realAftercareEmailEnabled({}), false);
  assert.equal(realVariationFileEnabled({}), false);
  assert.equal(nativeVariationFileEnabled({}), false);
  assert.equal(aftercareRunOpen({ PLATFORM_NATIVE_AFTERCARE_RUN: "1" }, false), false);
  assert.equal(aftercareRunOpen({ PLATFORM_NATIVE_AFTERCARE_RUN: "1", PLATFORM_REAL_AFTERCARE_RUN: "1" }, false), true);
  assert.equal(variationFileOpen({ PLATFORM_NATIVE_VARIATION_FILE: "1" }, false), false);
  assert.equal(variationFileOpen({ PLATFORM_NATIVE_VARIATION_FILE: "1", PLATFORM_REAL_VARIATION_FILE: "1" }, false), true);
  assert.equal(aftercareQuoteRecentFolder, recentQuoteFolder.emoro);
  assert.equal(recentQuoteFolder.emporo, "1SXMJRBd6LgzQj3zK0YMvcJ6ivcFD6Aoe");
  assert.notEqual(recentQuoteFolder.emoro, recentQuoteFolder.emporo);
  assert.equal(aftercareQuoteMoveAllowed("Approved (Webook)", false), true);
  assert.equal(aftercareQuoteMoveAllowed("Approved (Webook)", true), false);
  assert.equal(aftercareQuoteMoveAllowed("Pending Approved (aftercare)", false), false);
  assert.equal(aftercareExpireAllowed("Expired_Webhook", false), true);
  assert.equal(aftercareExpireAllowed("Expired", false), false);
  const start = warrantyStartForReminder("2026-12-13");
  assert.equal(aftercareDates(start)?.reminder, "2026-12-13");
  const letter = aftercareReminderLetter("TEST 97 Invoice Test St");
  assert.equal(letter.to, aftercareTestInbox);
  assert.equal(aftercareReminderLetter("1 Real St", true).to, aftercareRealInbox);
  assert.equal(aftercareReminderLetter("1 Real St", true).text, "1 Real St_Aftercare service is due in 14 days");
  assert.equal(letter.subject, "Aftercare Reminder_TEST 97 Invoice Test St_Emoro Building ");
  assert.equal(letter.text, "TEST 97 Invoice Test St_Aftercare service is due in 14 days");
  assert.equal(aftercareReminderOpen(new Date("2026-12-13T22:00:00Z")), true);
  assert.equal(aftercareReminderOpen(new Date("2026-12-13T08:00:00Z")), false);
  assert.equal(aftercareQuoteRecentFolder, "12zY7D4gfCerHOrEMzmdSSHBbEQz43eHt");
  assert.equal(aftercareApprovedFolder, "1BEmvVMrMta_SREMdORLdk2WokYY7wdyh");
  assert.notEqual(aftercareQuoteRecentFolder, aftercareApprovedFolder);
});

test("ticket steps use the live warranty columns, including the odd moved name", () => {
  assert.equal(aftercareTicketDocField, "Doc ID (aftercare ticket)");
  assert.equal(aftercareTicketPdfField, "PDF ID (aftercare ticket)");
  assert.equal(aftercareTicketUrlField, "URL (aftercare ticket)");
  assert.equal(aftercareTicketMovedField, "PDF File Moved (aftercare ticket)e)");
  assert.deepEqual(aftercareTicketDocProperties("doc-1"), {
    "Doc ID (aftercare ticket)": { rich_text: [{ type: "text", text: { content: "doc-1" } }] },
  });
  assert.deepEqual(aftercareTicketPdfProperties("pdf-1", "https://drive.google.com/file/d/pdf-1/view"), {
    "PDF ID (aftercare ticket)": { rich_text: [{ type: "text", text: { content: "pdf-1" } }] },
    "URL (aftercare ticket)": { url: "https://drive.google.com/file/d/pdf-1/view" },
  });
  const expired = aftercareExpireProperties();
  assert.equal((expired["Warrenty Status"] as { select: { name: string } }).select.name, "Expired");
  assert.equal(expired["Aftercare Status"], undefined);
  assert.deepEqual(expired["PDF File Moved (aftercare ticket)e)"], { checkbox: true });
});
