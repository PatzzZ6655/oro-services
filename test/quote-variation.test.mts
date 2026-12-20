import assert from "node:assert/strict";
import test from "node:test";

import { quoteDecisionFolders } from "@/lib/platform/drive/quote-decision";
import { recentQuoteFolder } from "@/lib/platform/drive/quote-pdf";
import { quoteWordFolder } from "@/lib/platform/drive/quote-word";
import {
  runVariation,
  variationCopyProperties,
  variationEnabled,
  variationExportProperties,
  variationFileName,
  variationMoveProperties,
  variationRejectProperties,
  variationDecisionMark,
  fenceDecisionMark,
  nextVariationStep,
  variationPdfName,
  variationTemplate,
  variationTokens,
} from "@/lib/platform/drive/quote-variation";

const jobId = "42f91037-f9ca-8100-a6aa-d3485b787543";
const quoteId = "42f91037-f9ca-8111-b6aa-d3485b787543";

test("the next variation is V1 until that doc exists, then V2", () => {
  assert.equal(nextVariationStep("", ""), "copy1");
  assert.equal(nextVariationStep("doc-v1", ""), "copy2");
  assert.equal(nextVariationStep("doc-v1", "doc-v2"), "");
});

test("variation stays off unless the flag is exactly 1", () => {
  assert.equal(variationEnabled({}), false);
  assert.equal(variationEnabled({ PLATFORM_NATIVE_VARIATION: "true" }), false);
  assert.equal(variationEnabled({ PLATFORM_NATIVE_VARIATION: "1" }), true);
});

test("file names match Make, including the Emoro Variation 1 space", () => {
  const address = "Unit 4/32 Foote St";
  assert.equal(variationFileName({ business: "emoro", kind: "variation1", quoteId: "EMB_Q_0061", address, issueDate: "2026-11-23" }), "EMB_Q_0061_V1_Unit 4/32 Foote St_2026-11-23_Emoro Building ");
  assert.equal(variationFileName({ business: "emoro", kind: "variation2", quoteId: "EMB_Q_0061", address, issueDate: "2026-11-23" }), "EMB_Q_0061_V2_Unit 4/32 Foote St_2026-11-23_Emoro Building");
  assert.equal(variationFileName({ business: "emoro", kind: "fence", quoteId: "EMB_Q_0061", address, issueDate: "2026-11-23" }), "EMB_Q_0061_Unit 4/32 Foote St_2026-11-23_Emoro Building");
  assert.equal(variationFileName({ business: "emporo", kind: "variation1", quoteId: "EMP_Q_0009", address, issueDate: "2026-11-23T10:00:00+11:00" }), "EMP_Q_0009_V1_Unit 4/32 Foote St_2026-11-23_Emporo Plumbing");
  assert.equal(variationPdfName("EMB_Q_0061_V1_Unit 4/32 Foote St_2026-11-23_Emoro Building "), "EMB_Q_0061_V1_Unit 4/32 Foote St_2026-11-23_Emoro Building .pdf");
});

test("tokens and Notion writes have no date and no email", () => {
  const tokens = variationTokens({ kind: "variation1", customer: "Pat", address: "1 High St", quoteId: "EMB_Q_0001", issueDate: "2026-12-09", validUntil: "", amountEx: "", gst: "", amountInc: "" });
  assert.deepEqual(tokens.map((item) => item.oldText), ["customer_name", "property_address", "original_quote_number", "variation_date"]);
  const fence = variationTokens({ kind: "fence", customer: "Pat", address: "1 High St", quoteId: "EMB_Q_0001", issueDate: "2026-12-09", validUntil: "2026-12-23", amountEx: "100", gst: "10", amountInc: "110" });
  assert.equal(fence.some((item) => item.oldText === "stimated_total"), false);
  assert.equal(JSON.stringify(variationCopyProperties("variation1", "doc-1")).includes("date"), false);
  assert.equal(variationCopyProperties("fence", "doc-2").job, null);
  const exported = variationExportProperties("variation1", "pdf-1", "https://drive.google.com/file/d/pdf-1/view");
  assert.equal(JSON.stringify(exported).includes('"date"'), false);
  assert.equal((exported.Status as { select: { name: string } }).select.name, "Pending Approved (variation 1)");
  const moved = variationMoveProperties("variation2");
  assert.equal(JSON.stringify(moved).includes('"date"'), false);
  assert.equal((moved.quote["PDF Moved (Variation 2)"] as { checkbox: boolean }).checkbox, true);
  assert.equal((moved.job.Status as { select: { name: string } }).select.name, "Variation 2");
  const rejected = variationRejectProperties("variation1");
  assert.equal(rejected.status, "Rejected (variation 1)_Webhook");
  assert.equal(variationDecisionMark("variation1", "Approved (variation 1)_Webhook", false), "approve");
  assert.equal(variationDecisionMark("variation2", "Rejected (variation 2)_Webhook", false), "reject");
  assert.equal(variationDecisionMark("variation2", "Approved (variation 1)_Webhook", false), "");
  assert.equal(variationDecisionMark("variation1", "", true), "approve");
  assert.equal(fenceDecisionMark("Approved (fence)_Webhook", ""), "approve");
  assert.equal(fenceDecisionMark("Rejected (fence)_Webhook", ""), "reject");
  assert.equal(fenceDecisionMark("Approved (variation 1)_Webhook", ""), "");
  assert.equal(fenceDecisionMark("Approved (variation 1)_Webhook", "reject"), "reject");
});

function page(properties: Record<string, unknown>): Response {
  return Response.json({ properties });
}

function quotePage(): Record<string, unknown> {
  return {
    "Quote ID": { title: [{ plain_text: "EMB_Q_0061" }] },
    "Issue Date": { date: { start: "2026-11-23" } },
    "Due Date": { formula: { date: { start: "2026-12-07" } } },
    "Customer Name (rollup)": { rollup: { array: [{ title: [{ plain_text: "Pat" }] }] } },
    "Property (rollup)": { rollup: { array: [{ title: [{ plain_text: "Unit 4/32 Foote St" }] }] } },
    "Quoted Amount": { number: 100 },
    "Quoted Amount GST": { formula: { number: 10 } },
    "Quoted Amount (inc GST)": { formula: { number: 110 } },
    Job: { relation: [{ id: jobId }] },
    "Doc ID (Variation 1)": { rich_text: [{ plain_text: "doc-v1" }] },
    "PDF ID (Variation 1)": { rich_text: [{ plain_text: "pdf-v1" }] },
    "PDF Moved (Variation 1)": { checkbox: false },
  };
}

function jobPage(): Record<string, unknown> {
  return { Job: { title: [{ plain_text: "Test_ 99 Native Test St" }] }, "Property Address (rollup)": { rollup: { array: [{ title: [{ plain_text: "99 Native Test St" }] }] } } };
}

test("variation 1 copies the Emoro template into Draft and does not email", async () => {
  const calls: string[] = [];
  const result = await runVariation({
    action: "copy1",
    business: "emoro",
    jobId,
    pageId: quoteId,
    driveToken: "drive-token",
    notionToken: "notion-token",
    fetchImpl: (async (url: string, init?: RequestInit) => {
      const target = String(url);
      calls.push(`${init?.method ?? "GET"} ${target}`);
      assert.equal(target.includes("gmail"), false);
      if (target.includes("api.notion.com") && (init?.method ?? "GET") === "GET" && target.includes(quoteId)) {
        const properties = quotePage();
        properties["Doc ID (Variation 1)"] = { rich_text: [] };
        return page(properties);
      }
      if (target.includes("api.notion.com") && (init?.method ?? "GET") === "GET") return page(jobPage());
      if (target.includes(`/files/${variationTemplate.emoro.variation1}/copy`)) {
        const body = JSON.parse(String(init?.body)) as { name: string; parents: string[] };
        assert.equal(body.parents[0], quoteWordFolder.emoro);
        assert.equal(body.name.endsWith("Emoro Building "), true);
        return Response.json({ id: "new-doc", name: body.name });
      }
      if (target.includes("batchUpdate")) {
        const body = JSON.parse(String(init?.body)) as { requests: { replaceAllText: { containsText: { text: string } } }[] };
        assert.deepEqual(body.requests.map((item) => item.replaceAllText.containsText.text), ["customer_name", "property_address", "original_quote_number", "variation_date"]);
        return Response.json({ ok: true });
      }
      if (init?.method === "PATCH" && target.includes(quoteId)) {
        const body = JSON.parse(String(init.body)) as { properties: Record<string, { rich_text?: { text: { content: string } }[] }> };
        assert.equal(body.properties["Doc ID (Variation 1)"]?.rich_text?.[0]?.text.content, "new-doc");
        assert.equal(JSON.stringify(body).includes('"date"'), false);
        return Response.json({ ok: true });
      }
      if (init?.method === "PATCH") {
        const body = JSON.parse(String(init.body)) as { properties: { Status: { select: { name: string } } } };
        assert.equal(body.properties.Status.select.name, "Variation 1");
        return Response.json({ ok: true });
      }
      return new Response("missing", { status: 500 });
    }) as typeof fetch,
  });
  assert.equal(result.ok, true);
  assert.match(result.message, /Draft/);
  assert.equal(calls.some((call) => call.includes("gmail") || call.includes("sms")), false);
});

test("variation 1 PDF is exported into Recently and a filed PDF moves to Approved", async () => {
  const exported = await runVariation({
    action: "export1",
    business: "emoro",
    jobId,
    pageId: quoteId,
    driveToken: "drive-token",
    notionToken: "notion-token",
    fetchImpl: (async (url: string, init?: RequestInit) => {
      const target = String(url);
      if ((init?.method ?? "GET") === "GET" && target.includes("api.notion.com") && target.includes(quoteId)) return page(quotePage());
      if ((init?.method ?? "GET") === "GET" && target.includes("api.notion.com")) return page(jobPage());
      if (target.includes("/export")) return new Response(Uint8Array.of(0x25, 0x50, 0x44, 0x46), { status: 200 });
      if (target.includes("fields=name")) return Response.json({ name: "EMB_Q_0061_V1_addr_2026-11-23_Emoro Building " });
      if (target.includes("upload")) {
        const raw = new TextDecoder().decode(init?.body as Uint8Array);
        assert.match(raw, new RegExp(recentQuoteFolder.emoro));
        assert.match(raw, /Emoro Building \.pdf/);
        return Response.json({ id: "pdf-new", webViewLink: "https://drive.google.com/file/d/pdf-new/view" });
      }
      if (init?.method === "PATCH") {
        const body = JSON.parse(String(init.body)) as { properties: { Status: { select: { name: string } } } };
        assert.equal(body.properties.Status.select.name, "Pending Approved (variation 1)");
        assert.equal(JSON.stringify(body).includes('"date"'), false);
        return Response.json({ ok: true });
      }
      return new Response("missing", { status: 500 });
    }) as typeof fetch,
  });
  assert.equal(exported.ok, true);
  assert.match(exported.message, /Recently/);

  const moved = await runVariation({
    action: "move1",
    business: "emoro",
    jobId,
    pageId: quoteId,
    driveToken: "drive-token",
    notionToken: "notion-token",
    fetchImpl: (async (url: string, init?: RequestInit) => {
      const target = String(url);
      if ((init?.method ?? "GET") === "GET" && target.includes("api.notion.com") && target.includes(quoteId)) return page(quotePage());
      if ((init?.method ?? "GET") === "GET" && target.includes("api.notion.com")) return page(jobPage());
      if ((init?.method ?? "GET") === "GET" && target.includes("drive")) {
        return Response.json({ id: "pdf-v1", name: "v.pdf", mimeType: "application/pdf", parents: [recentQuoteFolder.emoro], trashed: false });
      }
      if (target.includes("addParents=")) {
        assert.match(target, new RegExp(quoteDecisionFolders.emoro.approve));
        return Response.json({ id: "pdf-v1" });
      }
      if (init?.method === "PATCH" && target.includes(quoteId)) {
        const body = JSON.parse(String(init.body)) as { properties: Record<string, { checkbox?: boolean; select?: { name: string } }> };
        assert.equal(body.properties["PDF Moved (Variation 1)"]?.checkbox, true);
        assert.equal(body.properties.Status?.select?.name, "Approved (variation 1)_Webhook");
        return Response.json({ ok: true });
      }
      if (init?.method === "PATCH") return Response.json({ ok: true });
      return new Response("missing", { status: 500 });
    }) as typeof fetch,
  });
  assert.equal(moved.ok, true);
  assert.match(moved.message, /Emoro Approved/);
});

test("rejecting variation 1 moves only that PDF to Cancelled and does not email", async () => {
  const calls: string[] = [];
  const rejected = await runVariation({
    action: "reject1",
    business: "emoro",
    jobId,
    pageId: quoteId,
    driveToken: "drive-token",
    notionToken: "notion-token",
    fetchImpl: (async (url: string, init?: RequestInit) => {
      const target = String(url);
      calls.push(`${init?.method ?? "GET"} ${target}`);
      assert.equal(target.includes("gmail") || target.includes("sms"), false);
      if ((init?.method ?? "GET") === "GET" && target.includes("api.notion.com") && target.includes(quoteId)) return page(quotePage());
      if ((init?.method ?? "GET") === "GET" && target.includes("api.notion.com")) return page(jobPage());
      if ((init?.method ?? "GET") === "GET" && target.includes("drive")) {
        return Response.json({ id: "pdf-v1", name: "v.pdf", mimeType: "application/pdf", parents: [recentQuoteFolder.emoro], trashed: false });
      }
      if (target.includes("addParents=")) {
        assert.match(target, new RegExp(quoteDecisionFolders.emoro.reject));
        assert.equal(target.includes(quoteDecisionFolders.emoro.approve), false);
        return Response.json({ id: "pdf-v1" });
      }
      if (init?.method === "PATCH" && target.includes(quoteId)) {
        const body = JSON.parse(String(init.body)) as { properties: Record<string, { checkbox?: boolean; select?: { name: string } }> };
        assert.equal(body.properties.Status?.select?.name, "Rejected (variation 1)_Webhook");
        assert.equal(body.properties["PDF Moved (Variation 1)"], undefined);
        assert.equal(body.properties["PDF ID (Variation 2)"], undefined);
        return Response.json({ ok: true });
      }
      if (init?.method === "PATCH") {
        assert.fail("Rejecting a variation must not change the job status.");
      }
      return new Response("missing", { status: 500 });
    }) as typeof fetch,
  });
  assert.equal(rejected.ok, true);
  assert.equal(rejected.status, "Rejected (variation 1)_Webhook");
  assert.match(rejected.message, /Emoro Cancelled/);
  assert.equal(calls.some((call) => call.includes("gmail") || call.includes("sms")), false);
});

test("rejecting Fence moves only the Fence PDF to Cancelled and does not email", async () => {
  const calls: string[] = [];
  const fencePdf = "EMB_Q_0061_Unit 4/32 Foote St_2026-11-23_Emoro Building.pdf";
  const rejected = await runVariation({
    action: "rejectFence",
    business: "emoro",
    jobId,
    pageId: quoteId,
    driveToken: "drive-token",
    notionToken: "notion-token",
    fetchImpl: (async (url: string, init?: RequestInit) => {
      const target = String(url);
      calls.push(`${init?.method ?? "GET"} ${target}`);
      assert.equal(target.includes("gmail") || target.includes("sms"), false);
      if ((init?.method ?? "GET") === "GET" && target.includes("api.notion.com") && target.includes(quoteId)) {
        const properties = quotePage();
        properties["Google Doc ID"] = { rich_text: [{ plain_text: "doc-fence" }] };
        return page(properties);
      }
      if ((init?.method ?? "GET") === "GET" && target.includes("api.notion.com")) return page(jobPage());
      if (target.includes("/drive/v3/files?")) {
        const query = decodeURIComponent(target.replace(/\+/g, " "));
        if (query.includes(fencePdf) && query.includes(recentQuoteFolder.emoro)) return Response.json({ files: [{ id: "pdf-fence" }] });
        return Response.json({ files: [] });
      }
      if ((init?.method ?? "GET") === "GET" && target.includes("pdf-fence")) {
        return Response.json({ id: "pdf-fence", name: fencePdf, mimeType: "application/pdf", parents: [recentQuoteFolder.emoro], trashed: false });
      }
      if (target.includes("addParents=")) {
        assert.match(target, /pdf-fence/);
        assert.match(target, new RegExp(quoteDecisionFolders.emoro.reject));
        assert.equal(target.includes("pdf-v1"), false);
        return Response.json({ id: "pdf-fence" });
      }
      if (init?.method === "PATCH" && target.includes(quoteId)) {
        const body = JSON.parse(String(init.body)) as { properties: Record<string, unknown> };
        assert.equal((body.properties.Status as { select: { name: string } }).select.name, "Rejected (fence)_Webhook");
        assert.equal(body.properties["PDF ID (Variation 1)"], undefined);
        assert.equal(body.properties["Doc ID (Variation 1)"], undefined);
        assert.equal(body.properties["PDF (Aftercare)"], undefined);
        return Response.json({ ok: true });
      }
      if (init?.method === "PATCH") assert.fail("Rejecting Fence must not change the job or another document.");
      return new Response("missing", { status: 500 });
    }) as typeof fetch,
  });
  assert.equal(rejected.ok, true);
  assert.equal(rejected.status, "Rejected (fence)_Webhook");
  assert.match(rejected.message, /Emoro Cancelled/);
  assert.equal(calls.some((call) => call.includes("gmail") || call.includes("sms")), false);
});

test("a variation doc already on the quote is not copied again", async () => {
  let copied = false;
  const result = await runVariation({
    action: "copy1",
    business: "emoro",
    jobId,
    pageId: quoteId,
    driveToken: "drive-token",
    notionToken: "notion-token",
    fetchImpl: (async (url: string, init?: RequestInit) => {
      const target = String(url);
      if (target.includes("/copy")) copied = true;
      if (target.includes("api.notion.com") && (init?.method ?? "GET") === "GET" && target.includes(quoteId)) return page(quotePage());
      if (target.includes("api.notion.com") && (init?.method ?? "GET") === "GET") return page(jobPage());
      return Response.json({ ok: true });
    }) as typeof fetch,
  });
  assert.equal(result.ok, true);
  assert.equal(copied, false);
  assert.match(result.message, /not made/);
});

test("Emporo fence and a real job are refused", async () => {
  const fence = await runVariation({
    action: "fence",
    business: "emporo",
    jobId,
    pageId: quoteId,
    driveToken: "drive-token",
    notionToken: "notion-token",
    fetchImpl: (async () => page({})) as typeof fetch,
  });
  assert.equal(fence.http, 400);
  assert.match(fence.message, /Emoro only/);

  const real = await runVariation({
    action: "copy1",
    business: "emoro",
    jobId,
    pageId: quoteId,
    driveToken: "drive-token",
    notionToken: "notion-token",
    fetchImpl: (async (url: string) => {
      const target = String(url);
      if (target.includes(quoteId)) return page({ ...quotePage(), "Quote ID": { title: [{ plain_text: "EMB_Q_0002" }] } });
      return page({ Job: { title: [{ plain_text: "Washer" }] }, "Property Address (rollup)": { rollup: { array: [{ title: [{ plain_text: "12 Smith St" }] }] } }, "Contact Phone": { rollup: { array: [{ phone_number: "0412345678" }] } } });
    }) as typeof fetch,
  });
  assert.equal(real.http, 403);
  assert.equal(real.changed, false);
});
