import assert from "node:assert/strict";
import test from "node:test";

import { jobHasInstalment, nativeInvoiceChoiceLabel, nativeInvoiceTypeList, nativeInvoiceTypes } from "@/lib/jobs-app/invoice";

test("Final (balance) appears only after a deposit or stage invoice", () => {
  assert.deepEqual(nativeInvoiceTypes, ["general", "deposit", "stage1", "stage2"]);
  assert.deepEqual(nativeInvoiceTypeList(false), ["general", "deposit", "stage1", "stage2"]);
  assert.deepEqual(nativeInvoiceTypeList(true), ["general", "deposit", "stage1", "stage2", "final"]);
  assert.equal(nativeInvoiceTypeList(false)[0], "general");
  assert.equal(nativeInvoiceChoiceLabel("final"), "Final (balance)");
  assert.equal(nativeInvoiceChoiceLabel("general"), "General");
  assert.equal(jobHasInstalment(["general"]), false);
  assert.equal(jobHasInstalment(["deposit"]), true);
  assert.equal(jobHasInstalment(["stage1", "general"]), true);
  assert.equal(jobHasInstalment(["stage2"]), true);
});
