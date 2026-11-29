import assert from "node:assert/strict";
import test from "node:test";
import { clauseAudience, notionWordingLibrary, selectClauses, selectWordingExamples, type WordingExample } from "@/lib/jobs-app/wording-library";

function example(partial: Partial<WordingExample> & Pick<WordingExample, "invoiceNo" | "jobType">): WordingExample {
  return {
    brand: "Emoro Building",
    objective: partial.objective ?? "",
    tasks: partial.tasks ?? "",
    notes: "",
    quality: partial.quality ?? "Basic (auto)",
    ...partial,
  };
}

test("wording examples prefer the company and the job type, and stay a short list", () => {
  const rows = [
    example({ invoiceNo: "E1", jobType: "fence", quality: "Gold (Pat picked)", objective: "Built a new fence." }),
    example({ invoiceNo: "E2", brand: "Emporo Plumbing", jobType: "tap / washer / leak repair", objective: "Replaced the kitchen tap washer." }),
    example({ invoiceNo: "E3", jobType: "tap / washer / leak repair", objective: "Replaced the kitchen tap washer." }),
    ...Array.from({ length: 12 }, (_, index) => example({ invoiceNo: `E${index + 10}`, jobType: "plaster / paint", objective: "Patched the wall." })),
  ];
  const picked = selectWordingExamples(rows, "emoro", { text: "Kitchen tap washer is leaking." });
  assert.equal(picked[0]?.invoiceNo, "E3");
  assert.equal(picked.some((row) => row.brand === "Emporo Plumbing"), false);
  assert.equal(picked.length <= 6, true);
});

test("clauses drop another company's note and another invoice type", () => {
  const rows = [
    { title: "Deposit", text: "This deposit is for the first stage only.", when: "deposit", applies: ["Deposit", "Emoro"], code: "D-COND-01" },
    { title: "Keys", text: "Keys were returned to the agency.", when: "keys", applies: ["General", "Emoro"], code: "N-HND-02" },
    { title: "Plumbing", text: "The gas fitting was left safe.", when: "gas", applies: ["Emporo"], code: "N-GAS-01" },
    { title: "Validity", text: "This quote is valid for 14 days.", when: "quote", applies: ["Emoro", "Emporo"], code: "N-QTE-01" },
  ];
  const picked = selectClauses(rows, "emoro", { text: "Return the keys to the agency.", invoiceType: "Final", document: "invoice" });
  assert.deepEqual(picked.map((row) => row.title), ["Keys"]);
  const quoted = selectClauses(rows, "emoro", { text: "quote validity and keys", document: "quote" });
  assert.deepEqual(quoted.map((row) => row.title), ["Validity"]);
  assert.equal(clauseAudience({ code: "N-QTE-02", applies: ["Emoro"] }), "quote");
  assert.equal(clauseAudience({ code: "N-HND-02", applies: ["General", "Final"] }), "invoice");
  assert.equal(clauseAudience({ code: "N-QTE-09", applies: ["General", "Emoro"] }), "shared");
});

test("both libraries follow next_cursor and a second read in the same request does not query again", async () => {
  const calls: { source: string; cursor: string }[] = [];
  const previous = process.env.NOTION_TOKEN;
  process.env.NOTION_TOKEN = "token";
  const fetchImpl: typeof fetch = async (input, init) => {
    const source = String(input).includes("42091037-f9ca-8145-b1e0-000b3df98661") ? "wording" : "clauses";
    const body = JSON.parse(String(init?.body ?? "{}")) as { start_cursor?: string };
    calls.push({ source, cursor: body.start_cursor ?? "" });
    if (source === "wording" && !body.start_cursor) {
      return json({
        has_more: true,
        next_cursor: "wording-2",
        results: [page({ "Invoice No": title("E1"), Brand: select("Emoro Building"), "Job Type": select("fence"), "Primary Objective": text("Built a fence."), Quality: select("Gold (Pat picked)") })],
      });
    }
    if (source === "wording") {
      return json({
        has_more: false,
        results: [page({ "Invoice No": title("E2"), Brand: select("Emoro Building"), "Job Type": select("tap / washer / leak repair"), "Primary Objective": text("Replaced the kitchen tap washer."), Tasks: text("Washer replaced."), Quality: select("Basic (auto)") })],
      });
    }
    if (!body.start_cursor) {
      return json({
        has_more: true,
        next_cursor: "clause-2",
        results: [page({ Clause: title("Old"), Text: text("Older wording."), Version: select("older"), "Applies to": multi(["General"]) })],
      });
    }
    return json({
      has_more: false,
      results: [page({ Clause: title("Keys"), Text: text("Keys were returned to the agency."), "When to use": text("keys"), Version: select("v1 current"), "Applies to": multi(["General", "Emoro"]) })],
    });
  };
  try {
    const library = notionWordingLibrary(fetchImpl);
    const first = await library.examples("emoro", { text: "The kitchen tap washer is leaking." });
    const second = await library.examples("emoro", { text: "Paint the fence." });
    const clauses = await library.clauses("emoro", { text: "keys", invoiceType: "Final" });
    await library.clauses("emoro");
    assert.equal(first[0]?.invoiceNo, "E2");
    assert.equal(second[0]?.invoiceNo, "E1");
    assert.deepEqual(clauses.map((row) => row.title), ["Keys"]);
    assert.deepEqual(calls, [
      { source: "wording", cursor: "" },
      { source: "wording", cursor: "wording-2" },
      { source: "clauses", cursor: "" },
      { source: "clauses", cursor: "clause-2" },
    ]);
  } finally {
    if (previous === undefined) delete process.env.NOTION_TOKEN;
    else process.env.NOTION_TOKEN = previous;
  }
});

test("a library read continues after the first 25 rows and keeps quote clauses off invoices", async () => {
  const calls: string[] = [];
  const previous = process.env.NOTION_TOKEN;
  process.env.NOTION_TOKEN = "token";
  const fetchImpl: typeof fetch = async (input, init) => {
    const source = String(input).includes("42091037-f9ca-8145-b1e0-000b3df98661") ? "wording" : "clauses";
    const body = JSON.parse(String(init?.body ?? "{}")) as { start_cursor?: string; page_size?: number };
    calls.push(`${source}:${body.start_cursor ?? ""}:${body.page_size}`);
    if (source === "wording" && !body.start_cursor) {
      return json({
        has_more: true,
        next_cursor: "wording-2",
        results: Array.from({ length: 25 }, (_, index) => page({
          "Invoice No": title(`E${index}`),
          Brand: select("Emoro Building"),
          "Job Type": select("plaster / paint"),
          "Primary Objective": text("Patched the wall."),
          Quality: select("Basic (auto)"),
        })),
      });
    }
    if (source === "wording") {
      return json({
        has_more: false,
        results: [page({
          "Invoice No": title("TAP"),
          Brand: select("Emoro Building"),
          "Job Type": select("tap / washer / leak repair"),
          "Primary Objective": text("Replaced the kitchen tap washer."),
          Quality: select("Gold (Pat picked)"),
        })],
      });
    }
    if (!body.start_cursor) {
      return json({
        has_more: true,
        next_cursor: "clause-2",
        results: Array.from({ length: 25 }, (_, index) => page({
          Clause: title(`Old ${index}`),
          Text: text("Older wording."),
          Code: text("N-OLD"),
          Version: select("older"),
          "Applies to": multi(["General"]),
        })),
      });
    }
    return json({
      has_more: false,
      results: [
        page({ Clause: title("Validity"), Text: text("This quote is valid for 14 days."), Code: text("N-QTE-01"), "When to use": text("quote"), Version: select("v1 current"), "Applies to": multi(["Emoro", "Emporo"]) }),
        page({ Clause: title("Keys"), Text: text("Keys were returned to the agency."), Code: text("N-HND-02"), "When to use": text("keys"), Version: select("v1 current"), "Applies to": multi(["General", "Final", "Emoro"]) }),
      ],
    });
  };
  try {
    const library = notionWordingLibrary(fetchImpl);
    const examples = await library.examples("emoro", { text: "The kitchen tap washer is leaking." });
    const invoice = await library.clauses("emoro", { text: "quote validity and keys", invoiceType: "Final", document: "invoice" });
    const quote = await library.clauses("emoro", { text: "quote validity and keys", document: "quote" });
    assert.equal(examples[0]?.invoiceNo, "TAP");
    assert.deepEqual(invoice.map((row) => row.title), ["Keys"]);
    assert.deepEqual(quote.map((row) => row.title), ["Validity"]);
    assert.equal(calls.filter((call) => call.startsWith("wording:")).length, 2);
    assert.equal(calls.filter((call) => call.startsWith("clauses:")).length, 2);
    assert.equal(calls.some((call) => call.endsWith(":25")), false);
  } finally {
    if (previous === undefined) delete process.env.NOTION_TOKEN;
    else process.env.NOTION_TOKEN = previous;
  }
});

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

function page(properties: Record<string, unknown>): { properties: Record<string, unknown> } {
  return { properties };
}

function title(value: string) {
  return { title: [{ plain_text: value }] };
}

function text(value: string) {
  return { rich_text: [{ plain_text: value }] };
}

function select(name: string) {
  return { select: { name } };
}

function multi(names: string[]) {
  return { multi_select: names.map((name) => ({ name })) };
}
