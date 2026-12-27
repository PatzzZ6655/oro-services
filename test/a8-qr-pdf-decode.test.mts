import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import test from "node:test";
import { TERMS_QR_URL, taxInvoiceQrPlan } from "@/lib/platform/invoices/invoice-qr";
import { QR_PDF_POINTS, LOGO_PDF_POINTS, renderLocalQrPng } from "@/lib/platform/invoices/invoice-qr-image";
import {
  defaultNativeV4Modules,
  renderNativeV4InvoicePdf,
  type NativeV4PdfFixture,
} from "@/lib/platform/invoices/native-v4-pdf";
import { deriveMoney } from "@/lib/platform/invoices/tokens";
import type { InvoiceBusiness, InvoiceKind } from "@/lib/platform/invoices/tokens";

const require = createRequire(import.meta.url);
const jsQR = require("jsqr") as (
  data: Uint8ClampedArray,
  width: number,
  height: number,
) => { data: string } | null;

const PRIMARY = "a8-synth-primary-token";
const PREVIOUS = "a8-synth-previous-token";
const INVALID = "short";
const BRANDS = ["emoro", "emporo"] as const satisfies readonly InvoiceBusiness[];
const KINDS = ["general", "final", "deposit", "stage1", "stage2"] as const satisfies readonly InvoiceKind[];

type PdfImage = {
  width: number;
  height: number;
  pdfWidth: number;
  pdfHeight: number;
  rgba: Uint8ClampedArray;
};

function fixture(business: InvoiceBusiness, kind: InvoiceKind, extra: Partial<NativeV4PdfFixture> = {}): NativeV4PdfFixture {
  return {
    business,
    kind,
    customerName: "Test Customer",
    address: "1 Test Street",
    invoiceNumber: business === "emoro" ? "TEST_INV_S801" : "TEST_INV_S802",
    issueDate: "2026-12-27",
    amountExGst: "123.45",
    workCompleted: "Synthetic isolated test work.",
    recommendation: "Monitor the synthetic fixture.",
    notes: "Synthetic notes only.",
    modules: defaultNativeV4Modules(),
    dueDays: 14,
    ...extra,
  };
}

function toRgba(image: { width: number; height: number; kind: number; data: Uint8Array }): Uint8ClampedArray {
  const pixels = image.width * image.height;
  const rgba = new Uint8ClampedArray(pixels * 4);
  if (image.kind === 3) {
    rgba.set(image.data.subarray(0, pixels * 4));
    return rgba;
  }
  if (image.kind === 2) {
    for (let i = 0, j = 0; i < pixels; i += 1, j += 3) {
      rgba[i * 4] = image.data[j] ?? 0;
      rgba[i * 4 + 1] = image.data[j + 1] ?? 0;
      rgba[i * 4 + 2] = image.data[j + 2] ?? 0;
      rgba[i * 4 + 3] = 255;
    }
    return rgba;
  }
  for (let i = 0; i < pixels; i += 1) {
    const value = image.data[i] ?? 0;
    rgba[i * 4] = value;
    rgba[i * 4 + 1] = value;
    rgba[i * 4 + 2] = value;
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

async function extractPdfImages(bytes: Uint8Array): Promise<PdfImage[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const pdf = await pdfjs.getDocument({ data: bytes, isEvalSupported: false, useSystemFonts: true }).promise;
  const images: PdfImage[] = [];
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const ops = await page.getOperatorList();
    let scaleX = 1;
    let scaleY = 1;
    for (let i = 0; i < ops.fnArray.length; i += 1) {
      const fn = ops.fnArray[i];
      const args = ops.argsArray[i] as number[] | undefined;
      if (fn === pdfjs.OPS.transform && args && args.length >= 4) {
        if (args[0] !== 1 || args[3] !== 1) {
          scaleX = Math.abs(args[0] ?? 1);
          scaleY = Math.abs(args[3] ?? 1);
        }
      }
      if (fn === pdfjs.OPS.paintImageXObject) {
        const name = (ops.argsArray[i] as [string, number, number])[0];
        const obj = await new Promise<{ width: number; height: number; kind: number; data: Uint8Array }>((resolve) => {
          page.objs.get(name, resolve);
        });
        images.push({
          width: obj.width,
          height: obj.height,
          pdfWidth: scaleX,
          pdfHeight: scaleY,
          rgba: toRgba(obj),
        });
      }
    }
  }
  await pdf.destroy();
  return images;
}

function assertQrAppearance(image: PdfImage): void {
  assert.ok(image.pdfWidth < LOGO_PDF_POINTS);
  assert.ok(image.pdfHeight < LOGO_PDF_POINTS);
  assert.equal(Math.round(image.pdfWidth), QR_PDF_POINTS);
  assert.equal(Math.round(image.pdfHeight), QR_PDF_POINTS);
  let firstBlack = image.width;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const i = (y * image.width + x) * 4;
      const r = image.rgba[i] ?? 255;
      const g = image.rgba[i + 1] ?? 255;
      const b = image.rgba[i + 2] ?? 255;
      if (r < 32 && g < 32 && b < 32) firstBlack = Math.min(firstBlack, x, y, image.width - 1 - x, image.height - 1 - y);
      if (r < 32 || g < 32 || b < 32) {
        assert.ok(r < 16 && g < 16 && b < 16, "QR dark modules must be pure black");
      }
    }
  }
  const versions = [21, 25, 29, 33, 37, 41, 45];
  const matched = versions.some((modules) => {
    const modulePx = image.width / (modules + 8);
    return firstBlack + 1.5 >= modulePx * 4;
  });
  assert.equal(matched, true, "QR quiet zone must be at least 4 modules");
}

test("local QR images are pure black with a 4-module quiet zone and stay smaller than the logo", async () => {
  const image = await renderLocalQrPng(TERMS_QR_URL);
  assert.equal(image.quietZoneModules, 4);
  assert.equal(image.dark, "#000000");
  assert.ok(QR_PDF_POINTS < LOGO_PDF_POINTS);
  const source = readFileSync(new URL("../src/lib/platform/invoices/invoice-qr-image.ts", import.meta.url), "utf8");
  assert.match(source, /QR images must be generated locally/);
  assert.doesNotMatch(source, /console\.(log|info|debug)/);
  await assert.rejects(() => renderLocalQrPng("https://api.qrserver.com/v1/create-qr-code/?data=secret"), /locally/);
});

test("ten brand-kind scenarios decode Terms QR from PDF images at actual PDF dimensions", async () => {
  const money = deriveMoney("123.45");
  assert.ok(money);
  assert.equal(Number(money.ex) + Number(money.gst), Number(money.inc));
  for (const business of BRANDS) {
    for (const kind of KINDS) {
      const rendered = await renderNativeV4InvoicePdf(fixture(business, kind), { PRICE_LIST_TOKEN: PRIMARY });
      assert.equal(rendered.leftover.length, 0);
      assert.notEqual(rendered.taxInvoiceFilename, rendered.companionFilename);
      assert.match(rendered.taxInvoiceFilename, /_Tax-Invoice\.pdf$/);
      assert.equal(rendered.termsPayload, TERMS_QR_URL);
      const images = await extractPdfImages(rendered.taxInvoicePdf);
      const logo = images.find((image) => image.pdfHeight === LOGO_PDF_POINTS);
      assert.ok(logo, `${business} ${kind} logo`);
      const qrs = images.filter((image) => Math.round(image.pdfHeight) === QR_PDF_POINTS);
      assert.ok(qrs.length >= 1, `${business} ${kind} QR`);
      for (const qr of qrs) assertQrAppearance(qr);
      const decoded = qrs.map((qr) => jsQR(qr.rgba, qr.width, qr.height)?.data ?? "");
      assert.equal(decoded.includes(TERMS_QR_URL), true, `${business} ${kind} Terms`);
      const plan = taxInvoiceQrPlan(kind, { PRICE_LIST_TOKEN: PRIMARY, PRICE_LIST_TOKEN_PREVIOUS: PREVIOUS });
      if (kind === "general" || kind === "final") {
        assert.equal(qrs.length, 2);
        assert.equal(plan.showPriceListQr, true);
        assert.equal(decoded.includes(plan.priceListUrl ?? ""), true, `${business} ${kind} Price List`);
        assert.equal(decoded.some((value) => value.includes(PREVIOUS)), false);
      } else {
        assert.equal(qrs.length, 1);
        assert.equal(plan.showPriceListQr, false);
        assert.equal(rendered.priceListPayload, null);
        assert.equal(decoded.some((value) => value.includes("/price-list/")), false);
      }
      const text = Buffer.from(rendered.taxInvoicePdf).toString("latin1");
      assert.equal(text.includes("{{"), false);
    }
  }
});

test("missing or invalid synthetic tokens omit Price List QR on General and Final", async () => {
  for (const env of [{}, { PRICE_LIST_TOKEN: INVALID }, { PRICE_LIST_TOKEN_PREVIOUS: PREVIOUS }]) {
    for (const kind of ["general", "final"] as const) {
      const rendered = await renderNativeV4InvoicePdf(fixture("emoro", kind), env);
      const images = await extractPdfImages(rendered.taxInvoicePdf);
      const qrs = images.filter((image) => Math.round(image.pdfHeight) === QR_PDF_POINTS);
      const decoded = qrs.map((qr) => jsQR(qr.rgba, qr.width, qr.height)?.data ?? "");
      assert.equal(decoded.includes(TERMS_QR_URL), true);
      assert.equal(decoded.some((value) => value.includes("/price-list/")), false);
    }
  }
});

test("long content paginates and dual PDF names stay distinct", async () => {
  const rendered = await renderNativeV4InvoicePdf(fixture("emporo", "general", { longContent: true }), { PRICE_LIST_TOKEN: PRIMARY });
  assert.ok(rendered.pageCount > 1);
  assert.notEqual(rendered.taxInvoiceFilename, rendered.companionFilename);
});
