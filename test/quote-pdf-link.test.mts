import assert from "node:assert/strict";
import test from "node:test";
import { applyQuotePdfUpdate, quoteFileLink, quotePdfHref, quoteUpdateShouldSend, quoteUpdateTap } from "@/lib/platform/billing/quote-link";

const oldFile = "1OldTrashedPdfFileId000000000000";
const newFile = "1JtlMw9AXommH3FWsVx1JfdkXNgyLJ0Vl";

test("the Update response replaces the PDF link with the new Drive file immediately", () => {
  const href = quotePdfHref({
    pdfId: newFile,
    pdfUrl: `https://drive.google.com/file/d/${oldFile}/view`,
  });
  assert.equal(href, `https://drive.google.com/file/d/${newFile}/view`);
  assert.equal(quoteFileLink("", `https://drive.google.com/file/d/${oldFile}/view`), `https://drive.google.com/file/d/${oldFile}/view`);
  const quotes = [
    { pageId: "notion-1", quoteId: "TEST_Q_S006", pdfUrl: `https://drive.google.com/file/d/${oldFile}/view` },
    { pageId: "shadow-1", quoteId: "TEST_Q_S006", pdfUrl: `https://drive.google.com/file/d/${oldFile}/view` },
    { pageId: "notion-2", quoteId: "TEST_Q_S005", pdfUrl: "https://drive.google.com/file/d/other/view" },
  ];
  const next = applyQuotePdfUpdate(quotes, { pageId: "notion-1", quoteId: "TEST_Q_S006" }, { pdfId: newFile, pdfUrl: `https://drive.google.com/file/d/${oldFile}/view` });
  assert.equal(next[0]?.pdfUrl, href);
  assert.equal(next[1]?.pdfUrl, href);
  assert.equal(next[2]?.pdfUrl, quotes[2]?.pdfUrl);
  const unchanged = applyQuotePdfUpdate(quotes, { pageId: "notion-1", quoteId: "TEST_Q_S006" }, {});
  assert.equal(unchanged[0]?.pdfUrl, quotes[0]?.pdfUrl);
  const lock = { held: false };
  assert.equal(quoteUpdateShouldSend("doc-1", lock), true);
  assert.equal(quoteUpdateShouldSend("doc-1", lock), false);
  assert.equal(quoteUpdateShouldSend("", { held: false }), false);
  assert.equal(quoteUpdateTap(100, 104), true);
  assert.equal(quoteUpdateTap(100, 140), false);
});
