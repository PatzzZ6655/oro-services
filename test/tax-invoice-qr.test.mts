import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { PDFDocument } from "pdf-lib";
import { invoiceShowsPriceListQr, TERMS_QR_URL, taxInvoiceQrPlan } from "@/lib/platform/invoices/invoice-qr";
import {
  renderTaxInvoicePdf,
  taxInvoiceLogoDrawSize,
  taxInvoiceQrDrawSize,
} from "@/lib/platform/invoices/tax-invoice-pdf";
import type { InvoiceBusiness, InvoiceKind } from "@/lib/platform/invoices/tokens";

const TOKEN = "price-list-token-primary-001";
const businesses: InvoiceBusiness[] = ["emoro", "emporo"];
const kinds: InvoiceKind[] = ["general", "deposit", "final", "stage1", "stage2"];

async function pdfText(bytes: Uint8Array): Promise<string> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({ data: bytes, isEvalSupported: false, useSystemFonts: true });
  const pdf = await task.promise;
  const pages: string[] = [];
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    pages.push(content.items.map((item) => ("str" in item ? item.str : "")).join("\n"));
  }
  await pdf.destroy();
  return pages.join("\n");
}

async function pdfKeywords(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  return doc.getKeywords() ?? "";
}

function pngSize(file: string): { width: number; height: number } {
  const bytes = readFileSync(file);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function logoQrSizes(business: InvoiceBusiness): { logoWidth: number; logoHeight: number; qrSize: number } {
  const file = join(process.cwd(), business === "emoro" ? "public/logos/emoro-building.png" : "public/logos/emporo-plumbing.png");
  const png = pngSize(file);
  const logo = taxInvoiceLogoDrawSize(business, png.width, png.height);
  return { logoWidth: logo.width, logoHeight: logo.height, qrSize: taxInvoiceQrDrawSize(logo.width, logo.height) };
}

async function pdfPageItems(bytes: Uint8Array) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, useSystemFonts: true });
  const pdf = await task.promise;
  const page = await pdf.getPage(1);
  const content = await page.getTextContent();
  const items = content.items.flatMap((item) => ("str" in item ? [{ str: item.str, transform: item.transform, width: item.width }] : []));
  await pdf.destroy();
  return items;
}

async function footerCaptionColors(bytes: Uint8Array): Promise<Array<[number, number, number]>> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, useSystemFonts: true });
  const pdf = await task.promise;
  const page = await pdf.getPage(1);
  const ops = await page.getOperatorList();
  const colors: Array<[number, number, number]> = [];
  let fill: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < ops.fnArray.length; i += 1) {
    const fn = ops.fnArray[i];
    const args = ops.argsArray[i];
    if (fn === pdfjs.OPS.setFillRGBColor) {
      fill = [Number(args[0]), Number(args[1]), Number(args[2])];
    }
    if (fn === pdfjs.OPS.showText || fn === pdfjs.OPS.showSpacedText) {
      colors.push(fill);
    }
  }
  await pdf.destroy();
  return colors;
}

function sample(business: InvoiceBusiness, kind: InvoiceKind, env?: Record<string, string | undefined>) {
  return renderTaxInvoicePdf({
    business,
    kind,
    customerName: "Test Client",
    address: "1 Test Street",
    invoiceId: business === "emoro" ? "EMB_INV_0200" : "EMP_INV_0160",
    issueDate: "2026-12-01",
    amountExGst: "1000",
    description: "Kitchen tap replacement and tidy-up.",
    env,
  });
}

test("Price List QR is only planned for General and Final invoices", () => {
  assert.equal(invoiceShowsPriceListQr("general"), true);
  assert.equal(invoiceShowsPriceListQr("final"), true);
  assert.equal(invoiceShowsPriceListQr("deposit"), false);
  assert.equal(invoiceShowsPriceListQr("stage1"), false);
  assert.equal(invoiceShowsPriceListQr("stage2"), false);
  assert.equal(TERMS_QR_URL, "https://www.orosvc.com/terms");
});

test("every Tax Invoice template renders the Terms QR and the unified reminder", async () => {
  for (const business of businesses) {
    for (const kind of kinds) {
      const bytes = await sample(business, kind, {});
      assert.equal(Buffer.from(bytes.subarray(0, 5)).toString(), "%PDF-");
      const keywords = await pdfKeywords(bytes);
      assert.match(keywords, /oro-terms-qr:https:\/\/www\.orosvc\.com\/terms/);
      const text = await pdfText(bytes);
      assert.match(text, /see QR code below/);
      assert.match(text, /(^|\n)Terms(\n|$)/);
      assert.equal(text.includes("Terms & Conditions"), false);
      assert.equal(text.includes("standard terms and conditions at orosvc.com/terms"), false);
    }
  }
});

test("General and Final invoices include the Price List QR when PRICE_LIST_TOKEN is set", async () => {
  const env = { PRICE_LIST_TOKEN: TOKEN };
  for (const business of businesses) {
    for (const kind of ["general", "final"] as const) {
      const plan = taxInvoiceQrPlan(kind, env);
      assert.equal(plan.priceListUrl, `https://www.orosvc.com/price-list/${TOKEN}`);
      const bytes = await sample(business, kind, env);
      const keywords = await pdfKeywords(bytes);
      assert.match(keywords, new RegExp(`oro-price-list-qr:https://www\\.orosvc\\.com/price-list/${TOKEN}`));
      const text = await pdfText(bytes);
      assert.match(text, /Price List/);
      assert.match(text, /(^|\n)Terms(\n|$)/);
      assert.equal(text.includes("Terms & Conditions"), false);
    }
  }
});

test("General and Final invoices omit the Price List QR when PRICE_LIST_TOKEN is unset or invalid", async () => {
  for (const env of [{}, { PRICE_LIST_TOKEN: "short" }, { PRICE_LIST_TOKEN: "bad token value!!" }]) {
    for (const kind of ["general", "final"] as const) {
      const plan = taxInvoiceQrPlan(kind, env);
      assert.equal(plan.priceListUrl, null);
      assert.equal(plan.showPriceListQr, false);
      const bytes = await sample("emoro", kind, env);
      const keywords = await pdfKeywords(bytes);
      assert.match(keywords, /oro-price-list-qr:omitted/);
      const text = await pdfText(bytes);
      assert.equal(text.includes("Price List"), false);
      assert.match(text, /(^|\n)Terms(\n|$)/);
      assert.equal(text.includes("Terms & Conditions"), false);
    }
  }
});

test("Stage and Deposit invoices never include the Price List QR even when PRICE_LIST_TOKEN is set", async () => {
  const env = { PRICE_LIST_TOKEN: TOKEN };
  for (const business of businesses) {
    for (const kind of ["deposit", "stage1", "stage2"] as const) {
      const plan = taxInvoiceQrPlan(kind, env);
      assert.equal(plan.showPriceListQr, false);
      assert.equal(plan.priceListUrl, null);
      const bytes = await sample(business, kind, env);
      const keywords = await pdfKeywords(bytes);
      assert.match(keywords, /oro-terms-qr:https:\/\/www\.orosvc\.com\/terms/);
      assert.match(keywords, /oro-price-list-qr:omitted/);
      const text = await pdfText(bytes);
      assert.equal(text.includes("Price List"), false);
      assert.match(text, /(^|\n)Terms(\n|$)/);
      assert.equal(text.includes("Terms & Conditions"), false);
    }
  }
});

test("each Tax Invoice QR stays no larger than the header logo and captions stay black", async () => {
  const env = { PRICE_LIST_TOKEN: TOKEN };
  for (const business of businesses) {
    const { logoWidth, logoHeight, qrSize } = logoQrSizes(business);
    assert.ok(qrSize <= logoWidth);
    assert.ok(qrSize <= logoHeight);
    assert.ok(qrSize < logoWidth);
    assert.ok(qrSize < logoHeight);

    const bytes = await sample(business, "final", env);
    const items = await pdfPageItems(bytes);
    const captions = items.filter((item) => item.str === "Price List" || item.str === "Terms");
    assert.equal(captions.length, 2);
    for (const caption of captions) {
      const x = caption.transform[4];
      assert.ok(x >= 40, `${caption.str} starts inside the left margin`);
      assert.ok(x + caption.width <= 595.28 - 40, `${caption.str} ends inside the right margin`);
    }
    const price = captions.find((item) => item.str === "Price List");
    const terms = captions.find((item) => item.str === "Terms");
    assert.ok(price && terms);
    assert.ok(price.transform[4] + price.width + 8 <= terms.transform[4]);
    const termsQrX = 595.28 - 40 - qrSize;
    const termsCenter = terms.transform[4] + terms.width / 2;
    assert.ok(Math.abs(termsCenter - (termsQrX + qrSize / 2)) < 0.6, "Terms caption stays centered under the Terms QR");

    const accountName = items.find((item) => item.str.startsWith("Account Name:"));
    const bsb = items.find((item) => item.str === "BSB: 033-070");
    const accountNumber = items.find((item) => item.str.startsWith("Account Number:"));
    assert.ok(accountName && bsb && accountNumber);
    assert.ok(accountName.transform[5] - bsb.transform[5] >= 22, "one blank line sits between Account Name and BSB");
    assert.ok(bsb.transform[5] - accountNumber.transform[5] >= 10, "BSB and Account Number stay on separate stacked lines");
    assert.ok(Math.abs(bsb.transform[4] - accountNumber.transform[4]) < 0.6);

    const colors = await footerCaptionColors(bytes);
    assert.ok(colors.length > 0);
    assert.ok(colors.every((color) => isBlack(color)));
  }
});

function channel(value: number): number {
  return value > 1 ? value / 255 : value;
}

function isBlack(color: [number, number, number]): boolean {
  return channel(color[0]) === 0 && channel(color[1]) === 0 && channel(color[2]) === 0;
}

function isWhite(color: [number, number, number]): boolean {
  return channel(color[0]) >= 0.99 && channel(color[1]) >= 0.99 && channel(color[2]) >= 0.99;
}

function isBlueish(color: [number, number, number]): boolean {
  const [r, g, b] = color.map(channel) as [number, number, number];
  return b > r && b >= g;
}

function isYellowish(color: [number, number, number]): boolean {
  const [r, g, b] = color.map(channel) as [number, number, number];
  return r >= b && g >= b && r + g > b * 2;
}

async function pdfPaintColors(bytes: Uint8Array): Promise<Array<[number, number, number]>> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, useSystemFonts: true });
  const pdf = await task.promise;
  const page = await pdf.getPage(1);
  const ops = await page.getOperatorList();
  const colors: Array<[number, number, number]> = [];
  for (let i = 0; i < ops.fnArray.length; i += 1) {
    const fn = ops.fnArray[i];
    const args = ops.argsArray[i];
    if (fn === pdfjs.OPS.setFillRGBColor || fn === pdfjs.OPS.setStrokeRGBColor) {
      colors.push([Number(args[0]), Number(args[1]), Number(args[2])]);
    }
  }
  await pdf.destroy();
  return colors;
}

async function pdfPageCount(bytes: Uint8Array): Promise<number> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPageCount();
}

test("normal Tax Invoices keep the upper section on one page with room above the line items", async () => {
  const env = { PRICE_LIST_TOKEN: TOKEN };
  for (const business of businesses) {
    for (const kind of kinds) {
      const bytes = await sample(business, kind, env);
      assert.equal(await pdfPageCount(bytes), 1, `${business} ${kind} should stay on one page`);
      const items = await pdfPageItems(bytes);
      const contact = items.find((item) => item.str.includes("ABN:"));
      const invoiceTo = items.find((item) => item.str === "INVOICE TO");
      const paymentTerms = items.find((item) => item.str.startsWith("Payment Terms:"));
      const firstSection = items.find((item) =>
        ["WORK COMPLETED", "PROJECT SCOPE", "SCHEDULING HOLD NOTE"].includes(item.str),
      );
      assert.ok(contact && invoiceTo && paymentTerms && firstSection);
      assert.ok(contact.transform[5] - invoiceTo.transform[5] >= 36, "contact line and metadata block have vertical room");
      assert.ok(paymentTerms.transform[5] - firstSection.transform[5] >= 36, "metadata block and line items have vertical room");
    }
  }
});

test("each Tax Invoice uses one brand palette and pure black text", async () => {
  const env = { PRICE_LIST_TOKEN: TOKEN };
  for (const business of businesses) {
    const bytes = await sample(business, business === "emoro" ? "final" : "stage2", env);
    const colors = await pdfPaintColors(bytes);
    assert.ok(colors.length > 0);
    for (const color of colors) {
      if (isBlack(color) || isWhite(color)) continue;
      if (business === "emoro") {
        assert.equal(isBlueish(color), false, `Emoro invoice used a blue colour ${color.join(",")}`);
        assert.equal(isYellowish(color), true, `Emoro invoice used a non-ochre colour ${color.join(",")}`);
      } else {
        assert.equal(isYellowish(color), false, `Emporo invoice used a yellow colour ${color.join(",")}`);
        assert.equal(isBlueish(color), true, `Emporo invoice used a non-blue colour ${color.join(",")}`);
      }
    }
    const textColors = await footerCaptionColors(bytes);
    assert.ok(textColors.every((color) => isBlack(color)));
  }
});
