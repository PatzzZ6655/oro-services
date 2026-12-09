import assert from "node:assert/strict";
import test from "node:test";

import { listQuoteIds } from "@/lib/jobs-app/quote-doc";
import { existingQuoteDriveNames, quoteScanFailure } from "@/lib/platform/drive/quote-names";
import { existingInvoiceNames, invoiceScanFailure } from "@/lib/platform/invoices/live-numbers";

test("a quote number is not reserved when Drive or Notion cannot be listed", async () => {
  await assert.rejects(existingQuoteDriveNames({ business: "emoro", driveToken: null, fetchImpl: async () => Response.json({}) }), /Couldn't check existing quote numbers/);
  let calls = 0;
  await assert.rejects(
    existingQuoteDriveNames({
      business: "emoro",
      driveToken: "drive",
      fetchImpl: async () => {
        calls += 1;
        return calls === 1 ? Response.json({ files: [{ name: "EMB_Q_0094_file" }] }) : new Response("no", { status: 500 });
      },
    }),
    new Error(quoteScanFailure),
  );
  const names = await existingQuoteDriveNames({
    business: "emporo",
    driveToken: "drive",
    fetchImpl: async () => Response.json({ files: [{ name: "EMP_Q_0080_file" }] }),
  });
  assert.deepEqual(names, ["EMP_Q_0080_file", "EMP_Q_0080_file", "EMP_Q_0080_file", "EMP_Q_0080_file"]);
  const previous = process.env.NOTION_TOKEN;
  process.env.NOTION_TOKEN = "token";
  try {
    await assert.rejects(listQuoteIds("emoro", async () => new Response("no", { status: 500 })), /quote list could not be read/);
  } finally {
    if (previous === undefined) delete process.env.NOTION_TOKEN;
    else process.env.NOTION_TOKEN = previous;
  }
});

test("an invoice number is not reserved when Drive or Notion cannot be listed", async () => {
  const previous = process.env.NOTION_TOKEN;
  process.env.NOTION_TOKEN = "token";
  try {
    await assert.rejects(existingInvoiceNames({ business: "emoro", driveToken: null, fetchImpl: async () => Response.json({}) }), new Error(invoiceScanFailure));
    await assert.rejects(
      existingInvoiceNames({
        business: "emoro",
        driveToken: "drive",
        fetchImpl: async (url) => (String(url).includes("notion") ? new Response("no", { status: 500 }) : Response.json({ files: [] })),
      }),
      new Error(invoiceScanFailure),
    );
    await assert.rejects(
      existingInvoiceNames({
        business: "emoro",
        driveToken: "drive",
        fetchImpl: async (url) => (String(url).includes("googleapis") ? new Response("no", { status: 403 }) : Response.json({ results: [], has_more: false })),
      }),
      new Error(invoiceScanFailure),
    );
    const names = await existingInvoiceNames({
      business: "emoro",
      driveToken: "drive",
      fetchImpl: async (url) => String(url).includes("notion")
        ? Response.json({ results: [{ properties: { "Invoice ID": { title: [{ plain_text: "EMB_INV_0204" }] } } }], has_more: false })
        : Response.json({ files: [{ name: "EMB_INV_0206_file.pdf" }] }),
    });
    assert.equal(names.includes("EMB_INV_0204"), true);
    assert.equal(names.includes("EMB_INV_0206_file.pdf"), true);
  } finally {
    if (previous === undefined) delete process.env.NOTION_TOKEN;
    else process.env.NOTION_TOKEN = previous;
  }
  const saved = process.env.NOTION_TOKEN;
  delete process.env.NOTION_TOKEN;
  try {
    await assert.rejects(existingInvoiceNames({ business: "emoro", driveToken: "drive", fetchImpl: async () => Response.json({}) }), new Error(invoiceScanFailure));
  } finally {
    if (saved === undefined) delete process.env.NOTION_TOKEN;
    else process.env.NOTION_TOKEN = saved;
  }
});
