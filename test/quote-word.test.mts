import assert from "node:assert/strict";
import test from "node:test";
import {
  copyQuoteWord,
  nativeQuoteWordAllowed,
  quoteWordBlocked,
  quoteWordFileName,
  quoteWordFolder,
  quoteWordReplacements,
  quoteWordTemplate,
  writeQuoteWordTokens,
} from "@/lib/platform/drive/quote-word";

test("native quote Word stays off unless the flag is on and the phone is the test mobile", () => {
  assert.equal(nativeQuoteWordAllowed({}, ["0430016655"]), false);
  assert.equal(nativeQuoteWordAllowed({ PLATFORM_NATIVE_QUOTE_WORD: "0" }, ["0430016655"]), false);
  assert.equal(nativeQuoteWordAllowed({ PLATFORM_NATIVE_QUOTE_WORD: "1" }, ["0412345678"]), false);
  assert.equal(nativeQuoteWordAllowed({ PLATFORM_NATIVE_QUOTE_WORD: "1" }, ["0430016655"]), true);
  assert.equal(nativeQuoteWordAllowed({ PLATFORM_NATIVE_QUOTE_WORD: "1" }, ["+61430016655"]), true);
});

test("the protected quote documents are refused", () => {
  assert.equal(quoteWordBlocked("EMB_Q_0064"), true);
  assert.equal(quoteWordBlocked("TEST_Q_S002"), true);
  assert.equal(quoteWordBlocked("TEST_Q_S003"), false);
  assert.equal(quoteWordBlocked("EMB_Q_0065"), false);
});

test("the copy uses Make's template, folder, and file name", async () => {
  assert.equal(
    quoteWordFileName("emoro", "TEST_Q_S003", "99 Native Test St", "2026-12-09"),
    "TEST_Q_S003_99 Native Test St_2026-12-09_Emoro Building",
  );
  assert.equal(
    quoteWordFileName("emporo", "TEST_Q_S003", "99 Native Test St", "2026-12-09"),
    "TEST_Q_S003_99 Native Test St_2026-12-09_Emporo Plumbing",
  );
  const calls: { url: string; method: string; body: string }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), method: init?.method ?? "GET", body: String(init?.body ?? "") });
    return new Response(JSON.stringify({ id: "copy-1", name: "copied" }), { status: 200 });
  };
  const copied = await copyQuoteWord({
    token: "access",
    business: "emoro",
    pricing: "one",
    name: quoteWordFileName("emoro", "TEST_Q_S003", "99 Native Test St", "2026-12-09"),
    fetchImpl,
  });
  assert.equal(copied.id, "copy-1");
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, new RegExp(`/files/${quoteWordTemplate.emoro.one}/copy`));
  assert.equal(calls[0].method, "POST");
  const body = JSON.parse(calls[0].body) as { name: string; parents: string[] };
  assert.equal(body.name, "TEST_Q_S003_99 Native Test St_2026-12-09_Emoro Building");
  assert.deepEqual(body.parents, [quoteWordFolder.emoro]);
  assert.equal(quoteWordTemplate.emoro.two, "1BpkRdTTVJcEyCf9abIx5MsXs5rWgDwgsrVSMw5eigZk");
  assert.equal(quoteWordTemplate.emporo.one, "1yX3NgyEj3qyjCLt57aWy6m_f3GSLPqDiKXn4Il79J8s");
  assert.equal(quoteWordTemplate.emporo.two, "1RiOLhA7cMzUgzNs1E9iZ6z0HJHktV6C8Hs-YLbbOHts");
  assert.equal(quoteWordFolder.emporo, "1SRIAcX52ejyzWktOPONCzWr25PMWcD3f");
});

test("a copy that comes back as the template is refused", async () => {
  const fetchImpl: typeof fetch = async () => new Response(JSON.stringify({ id: quoteWordTemplate.emporo.one }), { status: 200 });
  await assert.rejects(
    () => copyQuoteWord({ token: "access", business: "emporo", pricing: "one", name: "TEST_Q_S003_a_2026-12-09_Emporo Plumbing", fetchImpl }),
    /not copied/,
  );
});

test("header tokens keep Make's stimated_total spelling and never edit a template", async () => {
  const pairs = quoteWordReplacements({
    customer: "TEST Agency",
    address: "99 Native Test St",
    quoteId: "TEST_Q_S003",
    issueDate: "2026-12-09",
    validUntil: "2026-12-23",
    quotedAmount: 300,
  });
  assert.equal(pairs.find((pair) => pair.oldText === "stimated_total")?.newText, "300");
  assert.equal(pairs.find((pair) => pair.oldText === "Amount_estimate")?.newText, "330");
  assert.equal(pairs.some((pair) => pair.oldText === "estimated_total"), false);
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push(`${init?.method ?? "GET"} ${String(input)} ${String(init?.body ?? "")}`);
    return new Response("{}", { status: 200 });
  };
  await writeQuoteWordTokens({ token: "access", docId: "copy-1", replacements: pairs, fetchImpl });
  assert.match(calls[0], /documents\/copy-1:batchUpdate/);
  assert.match(calls[0], /stimated_total/);
  await assert.rejects(
    () => writeQuoteWordTokens({ token: "access", docId: quoteWordTemplate.emoro.one, replacements: pairs, fetchImpl }),
    /not copied/,
  );
  assert.equal(calls.length, 1);
});
