import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { exportQuotePdf, quoteDocumentLines, quoteDocumentUrl, quotePdfTextReady, quotePdfUrl } from "@/lib/platform/billing/quote-pdf";
import {
  approvalPrompt,
  looksLikeApproval,
  quotePreviewThread,
  quoteRecipient,
  quoteReply,
  quoteTestRecipient,
  searchWork,
  simpleQuoteEmail,
} from "@/lib/platform/billing/quote-mail";
import { invoicePrefillFromQuote } from "@/lib/platform/billing/quote-flow";
import { deliverQuoteReply } from "@/lib/platform/billing/quote-send";

const pm = "pm@example.com";

test("quote replies are short, for the PM, and different for each company", () => {
  const email = quoteReply({
    company: "emoro",
    kind: "email",
    address: "TEST 1 Test Street",
    subject: "Repair at TEST 1 Test Street",
    scope: "We will replace the tap.",
    lines: [{ label: "Tap", amount: "120.00" }],
    amount: "120.00",
  });
  const formal = quoteReply({ company: "emporo", kind: "formal", address: "TEST 1 Test Street", subject: "Re: Repair" });
  assert.match(email.text, /Emoro Building/);
  assert.match(email.text, /We will replace the tap/);
  assert.match(email.text, /120\.00/);
  assert.equal(email.subject, "Re: Repair at TEST 1 Test Street");
  assert.match(formal.text, /Emporo Plumbing/);
  assert.match(formal.text, /PDF/);
  assert.equal(formal.subject, "Re: Repair");
  assert.equal(/tenant/i.test(email.text + formal.text), false);
  assert.equal(/site inspection/i.test(email.text + formal.text), false);
  assert.equal(email.text.includes(pm), false);
});

test("sending is test-only and never uses the property manager address", async () => {
  assert.deepEqual(quoteRecipient({ testJob: false, flagOn: true }), { blocked: "Real-job quote email is not switched on. Nothing was sent." });
  assert.equal("blocked" in quoteRecipient({ testJob: true, flagOn: false }), true);
  const allowed = quoteRecipient({ testJob: true, flagOn: true });
  assert.equal("to" in allowed && allowed.to, quoteTestRecipient);
  let called = 0;
  const blocked = await deliverQuoteReply({
    env: { PLATFORM_BILLING_SHADOW: "1" },
    job: { address: "9 Hill Court" },
    company: "emoro",
    kind: "email",
    address: "9 Hill Court",
    subject: "Repair",
    threadId: "thread-1",
    send: async () => {
      called += 1;
      return true;
    },
  });
  assert.equal(blocked.sent, false);
  assert.equal(called, 0);
  const sentTo: string[] = [];
  const sent = await deliverQuoteReply({
    env: { PLATFORM_BILLING_SHADOW: "1" },
    job: { address: "TEST 1 Test Street" },
    company: "emoro",
    kind: "formal",
    address: "TEST 1 Test Street",
    subject: "Repair",
    threadId: "thread-1",
    pdf: new Uint8Array([1, 2, 3]),
    send: async (message) => {
      sentTo.push(message.to);
      assert.equal(message.cc, "");
      assert.equal(message.inReplyTo, "thread-1");
      assert.equal(message.attachments?.[0]?.contentType, "application/pdf");
      assert.equal(message.to === pm, false);
      return true;
    },
  });
  assert.equal(sent.sent, true);
  assert.deepEqual(sentTo, [quoteTestRecipient]);
});

test("a PM approval is a prompt, not an automatic accept, and a refusal is not approval", () => {
  for (const line of ["OK", "okay", "Approved", "go ahead"]) assert.equal(looksLikeApproval(line), true, line);
  assert.equal(looksLikeApproval("not approved"), false);
  assert.equal(looksLikeApproval("Please do not go ahead"), false);
  const prompt = approvalPrompt(
    [{ from: pm, body: "Approved" }, { from: "tenant@example.com", body: "OK" }],
    pm,
  );
  assert.equal(prompt.show, true);
  assert.equal(prompt.excerpt, "Approved");
  assert.equal(approvalPrompt([{ from: "tenant@example.com", body: "OK" }], pm).show, false);
  const work = searchWork({
    pmEmail: pm,
    description: "OK",
    messages: [
      { from: pm, body: "Please replace the kitchen tap." },
      { from: pm, body: "Approved" },
    ],
  });
  assert.equal(work, "Please replace the kitchen tap.");
  const source = readFileSync(new URL("../src/lib/platform/billing/quote-mail.ts", import.meta.url), "utf8");
  assert.equal(/follow-up|no-reply reminder/i.test(source), false);
});

test("a formal quote PDF is a read-only export", async () => {
  const seen: { url: string; method: string }[] = [];
  const bytes = await exportQuotePdf("doc-1", (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push({ url: String(input), method: init?.method ?? "GET" });
    return new Response(new Uint8Array([37, 80, 68, 70]));
  }) as typeof fetch, "token");
  assert.equal(seen[0]?.method, "GET");
  assert.equal(seen[0]?.url, quotePdfUrl("doc-1"));
  assert.match(seen[0]?.url ?? "", /export/);
  assert.match(seen[0]?.url ?? "", /application%2Fpdf/);
  assert.equal(bytes[0], 37);
  assert.match(seen[0]?.url ?? "", /supportsAllDrives=true/);
  assert.equal(/\/files\/.*\/(move|permissions|trash)/.test(seen[0]?.url ?? ""), false);
  const redirected: string[] = [];
  const followed = await exportQuotePdf("doc-2", (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    redirected.push(`${init?.method ?? "GET"} ${url} auth=${Boolean(new Headers(init?.headers).get("authorization"))}`);
    if (url.includes("/export")) return new Response(null, { status: 302, headers: { location: "https://download.example/quote.pdf" } });
    return new Response(new Uint8Array([37, 80, 68, 70]));
  }) as typeof fetch, "token");
  assert.equal(followed[0], 37);
  assert.match(redirected[0] ?? "", /auth=true/);
  assert.match(redirected[1] ?? "", /auth=false/);
});

test("a Drive 403 is rendered from the Docs document and Make's file is not changed", async () => {
  const seen: string[] = [];
  const bytes = await exportQuotePdf("1XoW2c-doc", (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    seen.push(`${init?.method ?? "GET"} ${url}`);
    if (url.includes("/export")) {
      return new Response(JSON.stringify({ error: { code: 403, message: "The user has not granted the app read access to the file." } }), {
        status: 403,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({
      body: {
        content: [
          { paragraph: { elements: [{ textRun: { content: "We will supply and install a kitchen mixer tap.\n" } }] } },
          { table: { tableRows: [{ tableCells: [{ content: [{ paragraph: { elements: [{ textRun: { content: "Total: $165.00 including GST.\n" } }] } }] }] }] } },
        ],
      },
    }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch, "token");
  assert.equal(bytes[0], 0x25);
  assert.equal(bytes[1], 0x50);
  assert.equal(bytes[2], 0x44);
  assert.equal(bytes[3], 0x46);
  assert.equal(seen[0], `GET ${quotePdfUrl("1XoW2c-doc")}`);
  assert.equal(seen[1], `GET ${quoteDocumentUrl("1XoW2c-doc")}`);
  assert.equal(seen.some((line) => line.includes("docs.google.com")), false);
  assert.equal(seen.some((line) => /\/(upload|trash|permissions|move)/.test(line)), false);
  assert.equal(seen.some((line) => line.startsWith("POST") || line.startsWith("PATCH") || line.startsWith("PUT")), false);
});

test("quote text keeps paragraph order and table cells", () => {
  const lines = quoteDocumentLines({
    body: {
      content: [
        { paragraph: { elements: [{ textRun: { content: "Kitchen mixer tap.\n" } }] } },
        { paragraph: { elements: [{ textRun: { content: "\n" } }] } },
        { table: { tableRows: [{ tableCells: [{ content: [{ paragraph: { elements: [{ textRun: { content: "Total: $165.00 including GST." } }] } }] }] }] } },
      ],
    },
  });
  assert.deepEqual(lines, ["Kitchen mixer tap.", "Total: $165.00 including GST."]);
});

test("a TEST quote PDF is refused while a placeholder remains or the totals are missing", () => {
  const broken = "Bathroom vanity tap\nEstimated Total (excl. GST) $\n{{deposit_amount_inc_gst}}\n{{}}} to {{}} Hours (Est.)";
  assert.equal(quotePdfTextReady(broken, "300").some((problem) => problem.includes("placeholder")), true);
  const ready = "Kitchen mixer tap\nEstimated Total (excl. GST) $300\nESTIMATED TOTAL (incl. GST) $330";
  assert.deepEqual(quotePdfTextReady(ready, "300"), []);
  const bare = "Estimated Total (excl. GST):\n$ 300\nESTIMATED TOTAL (incl. GST):\n$\nDeposit\n$ 165\nTotal: including GST.";
  assert.equal(quotePdfTextReady(bare, "300").includes("The GST-inclusive total is missing."), true);
  assert.equal(quotePdfTextReady(bare, "").includes("The GST-inclusive total is missing."), true);
  const fixed = "Estimated Total (excl. GST):\n$ 300\nESTIMATED TOTAL (incl. GST):\n$ 330\nTotal: $330.00 including GST.";
  assert.deepEqual(quotePdfTextReady(fixed, "300"), []);
  assert.deepEqual(quotePdfTextReady(fixed, ""), []);
  assert.equal(ready.includes("{{"), false);
});

test("a job with a PM thread previews as a reply, and a job without one is a new email", () => {
  const linked = quotePreviewThread({
    clientSubject: "Quote for 9 Hill Court",
    storedThread: "thread-9",
    storedSubject: "Repair Request At 9 Hill Court",
    fallbackSubject: "Quote for 9 Hill Court",
  });
  assert.equal(linked.reply, "Reply in the existing thread");
  assert.equal(linked.threadId, "thread-9");
  assert.equal(linked.subject, "Repair Request At 9 Hill Court");
  const fresh = quotePreviewThread({ fallbackSubject: "Quote for TEST 1 Test Street" });
  assert.equal(fresh.reply, "New email");
  const simple = simpleQuoteEmail({ company: "emoro", address: "TEST 1 Test Street", description: "Supply and install a kitchen mixer tap.", amountEx: "300" });
  assert.equal(simple?.amountEx, "300");
  assert.equal(simple?.amountInc, "330");
  assert.match(simple?.text ?? "", /Supply and install a kitchen mixer tap\./);
  assert.match(simple?.text ?? "", /Total: \$330\.00 including GST\./);
  assert.equal((simple?.text ?? "").includes("Bathroom Vanity"), false);
  assert.equal(simpleQuoteEmail({ company: "emoro", address: "TEST 1 Test Street", description: "", amountEx: "300" }), null);
  const prefill = invoicePrefillFromQuote({ scope: "Supply and install a kitchen mixer tap.", lines: [], amount: "300", text: "Supply and install a kitchen mixer tap." }, "Replace the laundry tap too.");
  assert.equal(prefill.tasks[0]?.label, "Price as quoted");
  assert.match(prefill.tasks[0]?.text ?? "", /kitchen mixer tap/);
  assert.match(prefill.tasks[0]?.text ?? "", /300 ex GST/);
  assert.equal(prefill.tasks[1]?.label, "Additional work");
  assert.match(prefill.tasks[1]?.text ?? "", /laundry tap/);
  assert.equal(fresh.threadId, "");
  assert.equal(fresh.subject, "Quote for TEST 1 Test Street");
});
