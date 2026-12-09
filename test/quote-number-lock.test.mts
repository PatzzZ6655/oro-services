import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { highestQuoteSequence, nextQuoteId } from "@/lib/jobs-app/quote-doc";
import { claimRealQuoteNumber, reservedSequence } from "@/lib/platform/billing/quote-number";
import { quoteNameFolders } from "@/lib/platform/drive/quote-names";
import type { Query } from "@/lib/jobs/queries";

test("the next quote is one past Drive, Notion, the reserved counter, and the floor", () => {
  assert.equal(nextQuoteId([], "emoro"), "EMB_Q_0090");
  assert.equal(nextQuoteId([], "emporo"), "EMP_Q_0073");
  assert.equal(nextQuoteId(["EMB_Q_0065"], "emoro", 80), "EMB_Q_0090");
  assert.equal(highestQuoteSequence("emoro", ["EMB_Q_0095_Unit 2_746 Elgar Rd_Emoro Building.docx", "notes"], 90), 95);
  assert.equal(nextQuoteId(["EMB_Q_0095_Unit 2_746 Elgar Rd"], "emoro"), "EMB_Q_0096");
  assert.equal(nextQuoteId(["EMP_Q_0088 something"], "emporo", 200), "EMP_Q_0200");
  assert.equal(reservedSequence(0, 89), 90);
  assert.equal(reservedSequence(90, 89), 91);
  assert.equal(quoteNameFolders("emoro").length, 4);
});

test("two reservations wait on one lock and cannot take the same number", async () => {
  const quoteSql = readFileSync(new URL("../src/lib/platform/billing/quote-number.ts", import.meta.url), "utf8");
  const invoiceSql = readFileSync(new URL("../src/lib/platform/billing/invoice-doc.ts", import.meta.url), "utf8");
  for (const source of [quoteSql, invoiceSql]) {
    assert.match(source, /pg_advisory_xact_lock/);
    assert.match(source, /GREATEST\(found\.n, \$4::int\) \+ 1/);
    assert.match(source, /RETURNING number/);
  }
  let highest = 89;
  const query = (async (text: string, params: unknown[] = []) => {
    assert.match(text, /pg_advisory_xact_lock/);
    const external = Number(params[3]);
    const next = reservedSequence(highest, external);
    highest = next;
    const prefix = String(params[5]);
    return [{ number: `${prefix}${String(next).padStart(4, "0")}` }];
  }) as Query;
  const first = await claimRealQuoteNumber({ query, business: "emoro", jobId: "job-1", externalHighest: 89 });
  const second = await claimRealQuoteNumber({ query, business: "emoro", jobId: "job-2", externalHighest: 89 });
  assert.equal(first, "EMB_Q_0090");
  assert.equal(second, "EMB_Q_0091");
});
