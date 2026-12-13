import assert from "node:assert/strict";
import test from "node:test";
import { aftercareDates } from "@/lib/platform/fields";
import {
  aftercareExpireAllowed,
  aftercareQuoteMoveAllowed,
  aftercareReminderLetter,
  aftercareReminderOpen,
  aftercareTestInbox,
  nativeAftercareRunEnabled,
  nativeVariationFileEnabled,
  warrantyStartForReminder,
} from "@/lib/platform/drive/aftercare-actions";
import { flourishDay, flourishDocProperties, flourishMoney, flourishReplacements, nativeFlourishEnabled } from "@/lib/platform/drive/flourish-quote";

test("Flourish stays off, uses bracket tokens, and sets Quote Created", () => {
  assert.equal(nativeFlourishEnabled({}), false);
  assert.equal(nativeFlourishEnabled({ PLATFORM_NATIVE_FLOURISH_QUOTE: "1" }), true);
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
  assert.equal(nativeVariationFileEnabled({}), false);
  assert.equal(aftercareQuoteMoveAllowed("Approved (Webook)", false), true);
  assert.equal(aftercareQuoteMoveAllowed("Approved (Webook)", true), false);
  assert.equal(aftercareQuoteMoveAllowed("Pending Approved (aftercare)", false), false);
  assert.equal(aftercareExpireAllowed("Expired_Webhook", false), true);
  assert.equal(aftercareExpireAllowed("Expired", false), false);
  const start = warrantyStartForReminder("2026-12-13");
  assert.equal(aftercareDates(start)?.reminder, "2026-12-13");
  const letter = aftercareReminderLetter("TEST 97 Invoice Test St");
  assert.equal(letter.to, aftercareTestInbox);
  assert.equal(letter.subject, "Aftercare Reminder_TEST 97 Invoice Test St_Emoro Building ");
  assert.equal(letter.text, "TEST 97 Invoice Test St_Aftercare service is due in 14 days");
  assert.equal(aftercareReminderOpen(new Date("2026-12-13T22:00:00Z")), true);
  assert.equal(aftercareReminderOpen(new Date("2026-12-13T08:00:00Z")), false);
});
