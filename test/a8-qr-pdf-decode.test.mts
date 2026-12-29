import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { TERMS_QR_URL, taxInvoiceQrPlan } from "@/lib/platform/invoices/invoice-qr";
import { QR_PDF_POINTS, LOGO_PDF_POINTS, renderLocalQrPng, renderMatchedInvoiceQrPngs } from "@/lib/platform/invoices/invoice-qr-image";
import {
  NATIVE_V4_ACCENT_HEX,
  NATIVE_V4_QR_LABEL_PRICE_LIST,
  NATIVE_V4_QR_LABEL_TERMS,
  NATIVE_V4_QR_MM,
  NATIVE_V4_QR_PDF_POINTS,
} from "@/lib/platform/invoices/native-v4-spec";
import { nativeV4PaymentLines } from "@/lib/platform/invoices/native-v4-schedule";
import { defaultNativeV4Modules, renderNativeV4InvoicePdf, NATIVE_V4_PDF_HELPER_SCOPE, type NativeV4PdfFixture } from "@/lib/platform/invoices/native-v4-pdf";
import { decodeQrPayloads, rasterizePdfPages } from "@/lib/platform/invoices/native-v4-raster";
import { nativeV4TenScenarioFixtures, planNativeV4Scenario } from "@/lib/platform/invoices/native-v4-scenario";
import { deriveMoney } from "@/lib/platform/invoices/tokens";
import type { InvoiceBusiness, InvoiceKind } from "@/lib/platform/invoices/tokens";

const PRIMARY = "a8-synth-primary-token";
const PREVIOUS = "a8-synth-previous-token";
const INVALID = "short";
const BRANDS = ["emoro", "emporo"] as const satisfies readonly InvoiceBusiness[];
const KINDS = ["general", "final", "deposit", "stage1", "stage2"] as const satisfies readonly InvoiceKind[];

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

test("local QR images are pure black with a 4-module quiet zone and stay smaller than the logo", async () => {
  const image = await renderLocalQrPng(TERMS_QR_URL);
  assert.equal(image.quietZoneModules, 4);
  assert.equal(image.dark, "#000000");
  assert.equal(QR_PDF_POINTS, 72);
  assert.equal(NATIVE_V4_QR_PDF_POINTS, 72);
  assert.equal(NATIVE_V4_QR_MM, 25.4);
  assert.equal(NATIVE_V4_QR_LABEL_TERMS, "Terms");
  assert.equal(NATIVE_V4_QR_LABEL_PRICE_LIST, "Price List");
  assert.equal(NATIVE_V4_ACCENT_HEX.emoro, "#826236");
  assert.equal(NATIVE_V4_ACCENT_HEX.emporo, "#45697D");
  assert.ok(QR_PDF_POINTS < LOGO_PDF_POINTS);
  const source = readFileSync(new URL("../src/lib/platform/invoices/invoice-qr-image.ts", import.meta.url), "utf8");
  assert.match(source, /QR images must be generated locally/);
  await assert.rejects(() => renderLocalQrPng("https://api.qrserver.com/v1/create-qr-code/?data=secret"), /locally/);
});

test("V4 payment lines use the 30/30/30/10 schedule rather than half-amount math", () => {
  const deposit = nativeV4PaymentLines("deposit", "123.45");
  assert.equal(deposit.some((line) => line.includes("37.04") || line.includes("37.03")), true);
  assert.equal(deposit.some((line) => line.includes("61.73") || line.includes("61.72")), false);
  const plan = planNativeV4Scenario({
    business: "emoro",
    kind: "deposit",
    customerName: "Test Customer",
    address: "1 Test Street",
    invoiceNumber: "TEST_INV_S801",
    issueDate: "2026-12-27",
    amountExGst: "123.45",
    workCompleted: "Synthetic isolated test work.",
    recommendation: "Monitor the synthetic fixture.",
    notes: "Synthetic notes only.",
    dueDays: 14,
  });
  assert.deepEqual(plan.paymentLines, deposit);
});

test("Google Docs V4 planner covers all 10 brand-kind scenarios", () => {
  const money = deriveMoney("123.45");
  assert.ok(money);
  assert.equal(Number(money.ex) + Number(money.gst), Number(money.inc));
  const fixtures = nativeV4TenScenarioFixtures();
  assert.equal(fixtures.length, 10);
  for (const item of fixtures) {
    const plan = planNativeV4Scenario(item, { PRICE_LIST_TOKEN: PRIMARY });
    assert.equal(plan.termsUrl, TERMS_QR_URL);
    assert.equal(plan.leftover.length, 0);
    assert.ok(plan.modules.includes("Notes"));
    assert.ok(plan.modules.includes("Recommendation"));
    assert.ok(plan.paymentLines.length >= 3);
    if (item.kind === "general" || item.kind === "final") assert.equal(plan.showPriceListQr, true);
    else assert.equal(plan.showPriceListQr, false);
  }
  assert.equal(planNativeV4Scenario(fixtures[0]!, {}).showPriceListQr, false);
  assert.equal(planNativeV4Scenario(fixtures[0]!, { PRICE_LIST_TOKEN: INVALID }).showPriceListQr, false);
});

test("ten brand-kind scenarios decode Terms QR from rasterized PDF pages at print scale", async () => {
  assert.equal(NATIVE_V4_PDF_HELPER_SCOPE, "test-fixture-only");
  for (const business of BRANDS) {
    for (const kind of KINDS) {
      const rendered = await renderNativeV4InvoicePdf(fixture(business, kind), { PRICE_LIST_TOKEN: PRIMARY });
      assert.equal(rendered.leftover.length, 0);
      assert.notEqual(rendered.taxInvoiceFilename, rendered.companionFilename);
      const pages = rasterizePdfPages(rendered.taxInvoicePdf, 200);
      const decoded = pages.flatMap(decodeQrPayloads);
      assert.equal(decoded.includes(TERMS_QR_URL), true, `${business} ${kind} Terms`);
      const plan = taxInvoiceQrPlan(kind, { PRICE_LIST_TOKEN: PRIMARY, PRICE_LIST_TOKEN_PREVIOUS: PREVIOUS });
      if (kind === "general" || kind === "final") {
        assert.equal(decoded.includes(plan.priceListUrl ?? ""), true, `${business} ${kind} Price List`);
      } else {
        assert.equal(decoded.some((value) => value.includes("/price-list/")), false);
      }
    }
  }
});

test("missing or invalid synthetic tokens omit Price List QR on General and Final", async () => {
  for (const env of [{}, { PRICE_LIST_TOKEN: INVALID }, { PRICE_LIST_TOKEN_PREVIOUS: PREVIOUS }]) {
    for (const kind of ["general", "final"] as const) {
      const rendered = await renderNativeV4InvoicePdf(fixture("emoro", kind), env);
      const decoded = rasterizePdfPages(rendered.taxInvoicePdf, 200).flatMap(decodeQrPayloads);
      assert.equal(decoded.includes(TERMS_QR_URL), true);
      assert.equal(decoded.some((value) => value.includes("/price-list/")), false);
    }
  }
});


test("matched Terms/Price List symbols keep their distinct payloads at equal visual density",async()=>{
  const p=taxInvoiceQrPlan("general",{PRICE_LIST_TOKEN:PRIMARY});
  const pair=await renderMatchedInvoiceQrPngs(p.termsUrl,p.priceListUrl);
  assert.equal(pair.terms.version,5);
  assert.equal(pair.price?.version,pair.terms.version);
  assert.notEqual(pair.price?.payload,pair.terms.payload);
  const longer=taxInvoiceQrPlan("general",{PRICE_LIST_TOKEN:"a".repeat(128)});
  const matched=await renderMatchedInvoiceQrPngs(longer.termsUrl,longer.priceListUrl);
  assert.equal(matched.terms.version,matched.price?.version);
  assert.ok(matched.terms.version>=5);
});
