import assert from "node:assert/strict";
import test from "node:test";

import { nativeInvoiceTypes } from "@/lib/jobs-app/invoice";

test("the native tax invoice screen offers General first and leaves Final off the list", () => {
  assert.deepEqual(nativeInvoiceTypes, ["general", "deposit", "stage1", "stage2"]);
  assert.equal(nativeInvoiceTypes.includes("final"), false);
  assert.equal(nativeInvoiceTypes[0], "general");
});
