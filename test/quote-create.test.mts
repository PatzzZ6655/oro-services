import assert from "node:assert/strict";
import test from "node:test";
import { invoiceNumberForJob, isRealDocumentNumber } from "@/lib/jobs-app/invoice";
import { emptyBulletRequests, fillQuotePlaceholders, quoteFiguresFromText, quoteHeaderRequests, quoteLayoutRepairRequests } from "@/lib/jobs-app/quote-doc";
import {
  chooseQuotePage,
  docTextHasQuotePlaceholders,
  googleDocPlainText,
  isIssuedQuoteId,
  melbourneDate,
  nextQuoteId,
  quoteAmountRequests,
  quoteHookBody,
  quoteIdForCreate,
  quoteLeftoverPlaceholderRequests,
  planQuoteCreate,
  quoteCreateEnabled,
  quoteDocPollDelaysMs,
  quoteIdPrefix,
  quoteIssueDate,
  quotePropertyKey,
  quoteValidUntil,
  quoteWordingError,
  redactGoogleBody,
  waitForQuoteDocId,
  jobPropertyKey,
} from "@/lib/jobs-app/quote-doc";

test("quote numbers follow EMB_Q and EMP_Q, and valid until is 14 days after the Melbourne issue date", () => {
  assert.equal(nextQuoteId(["EMB_Q_0062", "EMB_QW_0004", "Jane_34 Darwin Rd"], "emoro"), "EMB_Q_0090");
  assert.equal(nextQuoteId(["EMB_Q_0104"], "emoro"), "EMB_Q_0105");
  assert.equal(nextQuoteId(["EMP_Q_0053"], "emporo"), "EMP_Q_0073");
  assert.equal(nextQuoteId([], "emporo"), "EMP_Q_0073");
  assert.equal(nextQuoteId(["EMP_Q_0090"], "emporo"), "EMP_Q_0091");
  assert.equal(quoteIdForCreate({ testJob: true, action: "create", existingQuoteId: "", business: "emoro", realNext: "EMB_Q_0065", shadowNumber: "TEST_Q_S001" }), "TEST_Q_S001");
  assert.equal(quoteIdForCreate({ testJob: true, action: "reuse", existingQuoteId: "EMB_Q_0064", business: "emoro", realNext: "EMB_Q_0065", shadowNumber: "TEST_Q_S002" }), "EMB_Q_0064");
  assert.equal(quoteIdForCreate({ testJob: true, action: "reuse", existingQuoteId: "Kitchen tap", business: "emoro", realNext: "EMB_Q_0065", shadowNumber: "TEST_Q_S003" }), "TEST_Q_S003");
  assert.equal(quoteIdForCreate({ testJob: false, action: "create", existingQuoteId: "", business: "emoro", realNext: "EMB_Q_0065", shadowNumber: "TEST_Q_S001" }), "EMB_Q_0065");
  assert.equal(/^(EMB_Q_|EMP_Q_)\d+$/.test("TEST_Q_S001"), false);
  assert.equal(isRealDocumentNumber("EMB_INV_0170"), true);
  assert.equal(isRealDocumentNumber("EMP_CN_0001"), true);
  assert.equal(isRealDocumentNumber("EMB_I_0004"), true);
  assert.equal(isRealDocumentNumber("TEST_INV_S001"), false);
  assert.equal(isRealDocumentNumber("TEST_CN_S001"), false);
  assert.equal(invoiceNumberForJob({ testJob: true, requested: "EMB_INV_0170", shadowNumber: "TEST_INV_S001" }), "TEST_INV_S001");
  assert.equal(invoiceNumberForJob({ testJob: true, requested: "TEST_CN_S002", shadowNumber: "TEST_CN_S009" }), "TEST_CN_S002");
  assert.equal(invoiceNumberForJob({ testJob: false, requested: "EMB_INV_0170", shadowNumber: "TEST_INV_S001" }), "EMB_INV_0170");
  const amounts = quoteAmountRequests("$ stimated_total\n$ Amount_estimate\n$ {{deposit_amount_inc_gst}}\n$ {{final_payment_inc_gst}}\nBecause this quotation is prepared without a full onsite assessment, pricing is provided as an estimate and may vary based on actual site conditions. Because this quotation is prepared without a full onsite assessment, pricing is transparently structured as a time-and-materials rate. This ensures you only pay for the exact time required to deliver the highest quality standard on-site.", "300");
  const replaced = Object.fromEntries(amounts.map((request) => [request.replaceAllText.containsText.text, request.replaceAllText.replaceText]));
  assert.equal(replaced.stimated_total, "300");
  assert.equal(replaced.Amount_estimate, "330");
  assert.equal(replaced["{{deposit_amount_inc_gst}}"], "165");
  assert.equal(replaced["{{final_payment_inc_gst}}"], "165");
  assert.equal(replaced["Total: including GST."], "Total: $330.00 including GST.");
  assert.equal(replaced["Because this quotation is prepared without a full onsite assessment, pricing is provided as an estimate and may vary based on actual site conditions."], undefined);
  const hook = quoteHookBody({ pageId: "page-1", quoteId: "TEST_Q_S001", customer: "Ada", address: "TEST 1 Test Street", issueDate: "2026-12-07", validUntil: "2026-12-21", quotedAmount: 300 });
  const quoted = (hook.data as { properties: { "Quoted Amount": { number: number | null }; "Quoted Amount (inc GST)": { formula: { number: number | null } } } }).properties;
  assert.equal(quoted["Quoted Amount"].number, 300);
  assert.equal(quoted["Quoted Amount (inc GST)"].formula.number, 330);
  assert.equal(isIssuedQuoteId("EMB_Q_0062", "emoro"), true);
  assert.equal(isIssuedQuoteId("EMB_QW_0004", "emoro"), false);
  assert.equal(isIssuedQuoteId("Kitchen leak", "emoro"), false);
  assert.equal(quoteIdPrefix("emoro"), "EMB_Q_");
  assert.equal(quoteValidUntil("2026-11-25"), "2026-12-09");
  assert.equal(quoteValidUntil("2026-12-25"), "2027-01-08");
  assert.equal(melbourneDate(new Date("2026-11-28T14:00:00Z")), "2026-11-29");
  assert.equal(melbourneDate(new Date("2026-11-28T12:00:00Z")), "2026-11-28");
  assert.equal(quoteIssueDate("2026-11-25T00:00:00.000Z", new Date("2026-11-29T00:00:00Z")), "2026-11-25");
  assert.equal(quoteIssueDate("", new Date("2026-11-28T14:00:00Z")), "2026-11-29");
});

test("a draft quote page is reused, and a page that already has a document is left alone", () => {
  const draft = { pageId: "draft", quoteId: "Job title", docId: "", issueDate: "", status: "Draft" };
  const done = { pageId: "done", quoteId: "EMB_Q_0062", docId: "doc-1", issueDate: "2026-11-25", status: "Draft Sent" };
  assert.equal(chooseQuotePage([draft]).action, "reuse");
  assert.equal(chooseQuotePage([done, draft]).action, "exists");
  assert.equal(chooseQuotePage([]).action, "create");
  assert.equal(quotePropertyKey("emoro"), "Property ");
  assert.equal(quotePropertyKey("emporo"), "Property");
  assert.equal(jobPropertyKey("emporo"), "Properties (Plumbing)");
});

test("a draft doc with placeholders is filled in place, and a filled doc is left alone", () => {
  const open = { pageId: "draft", quoteId: "EMB_Q_0063", docId: "doc-open", issueDate: "2026-11-25", status: "Draft" };
  const filled = { pageId: "sent", quoteId: "EMB_Q_0062", docId: "doc-filled", issueDate: "2026-11-25", status: "Draft Sent" };
  const bare = { pageId: "bare", quoteId: "EMB_Q_0064", docId: "", issueDate: "2026-11-20", status: "Draft" };
  assert.equal(planQuoteCreate([open], true).action, "fill");
  assert.equal(planQuoteCreate([open], false).action, "exists");
  assert.equal(planQuoteCreate([filled], true).action, "exists");
  assert.equal(planQuoteCreate([bare], false).action, "reuse");
  assert.equal(planQuoteCreate([], false).action, "create");
  assert.equal(planQuoteCreate([filled], false, true).action, "create");
  const leftovers = quoteLeftoverPlaceholderRequests("Estimated Duration {{}}} to {{}} Hours (Est.) and {{deposit_amount_inc_gst}}");
  assert.equal(leftovers.some((request) => request.replaceAllText.containsText.text === "{{}}} to {{}} Hours (Est.)"), false);
  assert.equal(leftovers.some((request) => request.replaceAllText.containsText.text === "{{}}"), false);
  assert.equal(leftovers.some((request) => request.replaceAllText.containsText.text === "{{deposit_amount_inc_gst}}"), true);
  const text = googleDocPlainText({ body: { content: [{ paragraph: { elements: [{ textRun: { content: "Hello {{service_overview}}." } }] } }] } });
  assert.equal(docTextHasQuotePlaceholders(text), true);
  assert.equal(docTextHasQuotePlaceholders("We will supply and install the tap."), false);
});

test("a Google wording failure keeps the status and drops tokens", async () => {
  const body = JSON.stringify({ error: { status: "PERMISSION_DENIED", message: "token ya29.SECRETTOKEN" } });
  assert.equal(quoteWordingError(403, body), "The quote wording could not be written. Google returned 403 PERMISSION_DENIED.");
  assert.equal(redactGoogleBody(body).includes("ya29.SECRETTOKEN"), false);
  const logs: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    logs.push(args.map((item) => String(item)).join(" "));
  };
  const previous = {
    id: process.env.GOOGLE_CLIENT_ID,
    secret: process.env.GOOGLE_CLIENT_SECRET,
    refresh: process.env.GOOGLE_DRIVE_REFRESH_TOKEN,
  };
  process.env.GOOGLE_CLIENT_ID = "client";
  process.env.GOOGLE_CLIENT_SECRET = "client-secret";
  process.env.GOOGLE_DRIVE_REFRESH_TOKEN = "refresh-secret";
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes("oauth2.googleapis.com")) return new Response(JSON.stringify({ access_token: "ya29.SECRETTOKEN" }), { status: 200 });
    if (url.includes(":batchUpdate")) return new Response(body, { status: 403 });
    return new Response(JSON.stringify({ body: { content: [] } }), { status: 200 });
  };
  try {
    await assert.rejects(
      () => fillQuotePlaceholders("doc-1", { serviceOverview: "We will supply and install the tap.", workItems: [], materials: "", notes: [] }, fetchImpl),
      /403 PERMISSION_DENIED/,
    );
    const logged = logs.join("\n");
    assert.match(logged, /quote google token refresh 200/);
    assert.match(logged, /quote docs batchUpdate 403/);
    assert.equal(logged.includes("ya29.SECRETTOKEN"), false);
    assert.equal(logged.includes("refresh-secret"), false);
    assert.equal(logged.includes("client-secret"), false);
  } finally {
    console.error = original;
    if (previous.id === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = previous.id;
    if (previous.secret === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
    else process.env.GOOGLE_CLIENT_SECRET = previous.secret;
    if (previous.refresh === undefined) delete process.env.GOOGLE_DRIVE_REFRESH_TOKEN;
    else process.env.GOOGLE_DRIVE_REFRESH_TOKEN = previous.refresh;
  }
});

type TextRun = { startIndex: number; endIndex: number; textRun: { content: string; textStyle: { bold: boolean } } };

function run(cursor: { n: number }, content: string, bold = false): TextRun {
  const startIndex = cursor.n;
  cursor.n += content.length;
  return { startIndex, endIndex: cursor.n, textRun: { content, textStyle: { bold } } };
}

function docParagraph(runs: TextRun[], listId = "") {
  return {
    startIndex: runs[0]?.startIndex ?? 0,
    endIndex: runs[runs.length - 1]?.endIndex ?? 0,
    paragraph: {
      elements: runs,
      ...(listId ? { bullet: { listId, nestingLevel: 0 } } : {}),
    },
  };
}

/** The Emoro one-price template keeps each scope, inclusion, and note line as its own bullet inside a table cell. */
function quoteBulletDoc() {
  const cursor = { n: 20 };
  const scope = [
    docParagraph([
      run(cursor, "Ground Floor Ensuite Vanity Tap Repair: ", true),
      run(cursor, "We will replace the cartridge.\n"),
    ], "kix.scope"),
    docParagraph([
      run(cursor, "Ground Floor Laundry Door Hinge: ", true),
      run(cursor, "We will re-secure the hinge.\n"),
    ], "kix.scope"),
    docParagraph([
      run(cursor, "", true),
      run(cursor, ": ", true),
      run(cursor, "", false),
      run(cursor, "\n"),
    ], "kix.scope"),
  ];
  const inclusions = [
    docParagraph([run(cursor, "\n")], "kix.inclusions"),
    docParagraph([run(cursor, "Installation labour and standard fixings.\n")], "kix.inclusions"),
  ];
  const notes = [
    docParagraph([run(cursor, "TEST job for the draft trial.\n")], "kix.notes"),
    docParagraph([run(cursor, "\n")], "kix.notes"),
    docParagraph([run(cursor, "\n")], "kix.notes"),
    docParagraph([run(cursor, "All works are subject to our standard terms.\n")], "kix.notes"),
  ];
  const details = [
    docParagraph([run(cursor, "Quote No: quote_number\n")]),
    docParagraph([run(cursor, "Date Issued: issue_date\n")]),
    docParagraph([run(cursor, "Valid Until: valid_until\n")]),
    docParagraph([run(cursor, "Property Address: property_address\n")]),
    docParagraph([run(cursor, "$ stimated_total\n")]),
    docParagraph([run(cursor, "$ Amount_estimate\n")]),
    docParagraph([run(cursor, "$ {{deposit_amount_inc_gst}}\n")]),
    docParagraph([run(cursor, "$ {{final_payment_inc_gst}}\n")]),
  ];
  const cell = (content: ReturnType<typeof docParagraph>[]) => ({ content });
  return {
    scope,
    inclusions,
    notes,
    doc: {
      body: {
        content: [
          {
            startIndex: 2,
            endIndex: cursor.n,
            table: {
              tableRows: [
                { tableCells: [cell(scope)] },
                { tableCells: [cell(inclusions)] },
                { tableCells: [cell(notes)] },
                { tableCells: [cell(details)] },
              ],
            },
          },
        ],
      },
    },
  };
}

test("empty quote bullets are removed and raw Make fields are filled without touching amounts", () => {
  const built = quoteBulletDoc();
  const colon = built.scope[2];
  const requests = emptyBulletRequests(built.doc);
  const starts = requests.map((request) => ("deleteContentRange" in request ? request.deleteContentRange.range.startIndex : request.deleteParagraphBullets.range.startIndex));
  assert.deepEqual(starts, [...starts].sort((left, right) => right - left));
  assert.equal(requests.some((request) => "deleteContentRange" in request && request.deleteContentRange.range.startIndex === built.scope[0]?.startIndex), false);
  assert.equal(requests.some((request) => "deleteContentRange" in request && request.deleteContentRange.range.startIndex === built.scope[1]?.startIndex), false);
  const colonBullet = requests.find((request) => "deleteParagraphBullets" in request && request.deleteParagraphBullets.range.startIndex === colon?.startIndex);
  const colonText = requests.find((request) => "deleteContentRange" in request && request.deleteContentRange.range.startIndex === colon?.startIndex);
  assert.equal(colonBullet && "deleteParagraphBullets" in colonBullet ? colonBullet.deleteParagraphBullets.range.endIndex : 0, colon?.endIndex);
  assert.equal(colonText && "deleteContentRange" in colonText ? colonText.deleteContentRange.range.endIndex : 0, (colon?.endIndex ?? 0) - 1);
  const emptyInclusion = built.inclusions[0];
  assert.deepEqual(
    requests.find((request) => "deleteContentRange" in request && request.deleteContentRange.range.startIndex === emptyInclusion?.startIndex),
    { deleteContentRange: { range: { startIndex: emptyInclusion?.startIndex, endIndex: emptyInclusion?.endIndex } } },
  );
  for (const note of built.notes.slice(1, 3)) {
    assert.deepEqual(
      requests.find((request) => "deleteContentRange" in request && request.deleteContentRange.range.startIndex === note.startIndex),
      { deleteContentRange: { range: { startIndex: note.startIndex, endIndex: note.endIndex } } },
    );
  }
  const keptNote = built.notes[3]?.startIndex;
  assert.equal(requests.some((request) => {
    const range = "deleteContentRange" in request ? request.deleteContentRange.range : request.deleteParagraphBullets.range;
    return range.startIndex === keptNote;
  }), false);
  const header = quoteHeaderRequests({
    docText: googleDocPlainText(built.doc),
    quoteId: "EMB_Q_0063",
    issueDate: "2026-11-29",
    validUntil: "2026-12-13",
    address: "1 Test Street, Testville",
  });
  assert.deepEqual(header.map((request) => request.replaceAllText.containsText.text), ["quote_number", "issue_date", "valid_until", "property_address"]);
  assert.equal(header[0]?.replaceAllText.replaceText, "EMB_Q_0063");
  assert.equal(header[1]?.replaceAllText.replaceText, "2026-11-29");
  assert.equal(header[2]?.replaceAllText.replaceText, "2026-12-13");
  assert.equal(header[3]?.replaceAllText.replaceText, "1 Test Street, Testville");
  assert.equal(header.some((request) => /stimated_total|Amount_estimate|deposit_amount_inc_gst|final_payment_inc_gst/.test(request.replaceAllText.containsText.text)), false);
  assert.equal(quoteHeaderRequests({ docText: googleDocPlainText(built.doc), quoteId: "EMB_Q_0063", issueDate: "2026-11-29", validUntil: "2026-12-13" }).some((request) => request.replaceAllText.containsText.text === "property_address"), false);
});

test("filling a quote writes the raw Make fields and then deletes the empty bullets", async () => {
  const built = quoteBulletDoc();
  const previous = {
    id: process.env.GOOGLE_CLIENT_ID,
    secret: process.env.GOOGLE_CLIENT_SECRET,
    refresh: process.env.GOOGLE_DRIVE_REFRESH_TOKEN,
  };
  process.env.GOOGLE_CLIENT_ID = "client";
  process.env.GOOGLE_CLIENT_SECRET = "client-secret";
  process.env.GOOGLE_DRIVE_REFRESH_TOKEN = "refresh-secret";
  const batches: { requests?: { replaceAllText?: { containsText?: { text?: string }; replaceText?: string }; deleteContentRange?: { range: { startIndex: number } } }[] }[] = [];
  let reads = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes("oauth2.googleapis.com")) return new Response(JSON.stringify({ access_token: "token" }), { status: 200 });
    if (url.includes(":batchUpdate")) {
      batches.push(JSON.parse(String(init?.body)));
      return new Response("{}", { status: 200 });
    }
    reads += 1;
    return new Response(JSON.stringify(reads === 1 ? built.doc : built.doc), { status: 200 });
  };
  const original = console.error;
  console.error = () => undefined;
  try {
    await fillQuotePlaceholders("doc-1", {
      serviceOverview: "We will repair the tap and the hinge.",
      workItems: [
        { title: "Vanity tap", desc: "Replace the cartridge." },
        { title: "Door hinge", desc: "Re-secure the hinge." },
        { title: "", desc: "" },
      ],
      materials: "",
      notes: ["Leave access.", "", ""],
    }, fetchImpl, { today: "2026-11-29", quoteId: "EMB_Q_0063", address: "1 Test Street, Testville", addressee: "Test Agency" });
    assert.equal(batches.length, 1);
    const texts = (batches[0]?.requests ?? []).map((request) => request.replaceAllText?.containsText?.text ?? "");
    assert.equal(texts.includes("quote_number"), true);
    assert.equal(texts.includes("issue_date"), true);
    assert.equal(texts.includes("valid_until"), true);
    assert.equal(texts.includes("property_address"), true);
    const deposit = (batches[0]?.requests ?? []).find((request) => request.replaceAllText?.containsText?.text === "{{deposit_amount_inc_gst}}");
    assert.equal(deposit?.replaceAllText?.replaceText, "");
    const hours = (batches[0]?.requests ?? []).find((request) => request.replaceAllText?.containsText?.text === "{{}}} to {{}} Hours (Est.)");
    assert.equal(hours, undefined);
    assert.equal((batches[0]?.requests ?? []).find((request) => request.replaceAllText?.containsText?.text === "quote_number")?.replaceAllText?.replaceText, "EMB_Q_0063");
    assert.equal((batches[0]?.requests ?? []).find((request) => request.replaceAllText?.containsText?.text === "property_address")?.replaceAllText?.replaceText, "1 Test Street, Testville");
    assert.equal((batches[0]?.requests ?? []).some((request) => request.deleteContentRange), false);
  } finally {
    console.error = original;
    if (previous.id === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = previous.id;
    if (previous.secret === undefined) delete process.env.GOOGLE_CLIENT_SECRET;
    else process.env.GOOGLE_CLIENT_SECRET = previous.secret;
    if (previous.refresh === undefined) delete process.env.GOOGLE_DRIVE_REFRESH_TOKEN;
    else process.env.GOOGLE_DRIVE_REFRESH_TOKEN = previous.refresh;
  }
});

test("quote figures are read back from the doc text", () => {
  const text = [
    "Quote No: TEST_Q_S004",
    "SERVICE OVERVIEW",
    "Supply and install a kitchen mixer tap.",
    "SCOPE OF WORKS",
    "Kitchen Mixer Tap Replacement",
    "Estimated Total (excl. GST):",
    "$ 300",
    "ESTIMATED TOTAL (incl. GST):",
    "$ 330",
    "Deposit — Due upon acceptance.",
    "$ 165",
    "Final Payment — Due on completion.",
    "$ 165",
  ].join("\n");
  const figures = quoteFiguresFromText(text);
  assert.equal(figures.quoteId, "TEST_Q_S004");
  assert.equal(figures.scope, "Supply and install a kitchen mixer tap.");
  assert.equal(figures.amountEx, "300");
  assert.equal(figures.amountInc, "330");
  assert.equal(figures.depositInc, "165");
  assert.equal(figures.finalInc, "165");
});

test("a bare incl-GST cell is filled and a blank Estimated Duration row is removed", () => {
  const doc = {
    body: {
      content: [
        {
          startIndex: 10,
          endIndex: 80,
          table: {
            tableRows: [
              {
                tableCells: [
                  { content: [{ startIndex: 12, endIndex: 44, paragraph: { elements: [{ textRun: { content: "ESTIMATED TOTAL (incl. GST):\n" } }] } }] },
                  { content: [{ startIndex: 45, endIndex: 48, paragraph: { elements: [{ textRun: { content: "$ \n" } }] } }] },
                ],
              },
            ],
          },
        },
        {
          startIndex: 80,
          endIndex: 160,
          table: {
            tableRows: [
              {
                tableCells: [
                  { content: [{ startIndex: 82, endIndex: 100, paragraph: { elements: [{ textRun: { content: "First Hour Rate\n" } }] } }] },
                  { content: [{ startIndex: 101, endIndex: 109, paragraph: { elements: [{ textRun: { content: "$150.00\n" } }] } }] },
                ],
              },
              {
                tableCells: [
                  { content: [{ startIndex: 110, endIndex: 160, paragraph: { elements: [{ textRun: { content: "Estimated Duration (Approximate time required for full scope completion)\n" } }] } }] },
                  { content: [{ startIndex: 161, endIndex: 162, paragraph: { elements: [{ textRun: { content: "\n" } }] } }] },
                ],
              },
            ],
          },
        },
        { startIndex: 170, endIndex: 194, paragraph: { elements: [{ textRun: { content: "Total: including GST.\n" } }] } },
      ],
    },
  };
  const requests = quoteLayoutRepairRequests(doc, "300");
  const row = requests.find((request) => "deleteTableRow" in request);
  assert.equal(row && "deleteTableRow" in row ? row.deleteTableRow.tableCellLocation.tableStartLocation.index : 0, 80);
  assert.equal(row && "deleteTableRow" in row ? row.deleteTableRow.tableCellLocation.rowIndex : -1, 1);
  const removed = requests.find((request) => "deleteContentRange" in request);
  assert.deepEqual(removed && "deleteContentRange" in removed ? removed.deleteContentRange.range : null, { startIndex: 45, endIndex: 47 });
  const inserted = requests.find((request) => "insertText" in request);
  assert.equal(inserted && "insertText" in inserted ? inserted.insertText.text : "", "$ 330");
  const footer = requests.find((request) => "replaceAllText" in request);
  assert.equal(footer && "replaceAllText" in footer ? footer.replaceAllText.replaceText : "", "Total: $330.00 including GST.");
  const kept = quoteLayoutRepairRequests(doc, "300").some((request) => "deleteTableRow" in request && request.deleteTableRow.tableCellLocation.rowIndex === 0);
  assert.equal(kept, false);
});

test("Create stays off unless QUOTE_CREATE_ENABLED is exactly 1, and the doc poll waits about 60 seconds", () => {
  assert.equal(quoteCreateEnabled("1"), true);
  assert.equal(quoteCreateEnabled("true"), false);
  assert.equal(quoteCreateEnabled(undefined), false);
  assert.equal(quoteDocPollDelaysMs.reduce((sum, delay) => sum + delay, 0), 60_000);
});

test("the doc id poll backs off and stops when Notion has the id", async () => {
  const reads: string[] = [];
  const waits: number[] = [];
  const previous = process.env.NOTION_TOKEN;
  process.env.NOTION_TOKEN = "token";
  const fetchImpl: typeof fetch = async (input) => {
    const url = String(input);
    reads.push(url);
    const docId = reads.length >= 3 ? "doc-9" : "";
    return new Response(JSON.stringify({ properties: { "Google Doc ID": { rich_text: docId ? [{ plain_text: docId }] : [] } } }), { status: 200 });
  };
  try {
    const docId = await waitForQuoteDocId("page-1", fetchImpl, async (ms) => {
      waits.push(ms);
    });
    assert.equal(docId, "doc-9");
    assert.deepEqual(waits, [1_000, 2_000]);
  } finally {
    if (previous === undefined) delete process.env.NOTION_TOKEN;
    else process.env.NOTION_TOKEN = previous;
  }
});
