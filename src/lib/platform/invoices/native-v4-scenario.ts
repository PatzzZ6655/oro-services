import { invoiceFillRequests, optionalModulesFor, stageScheduleFromEx } from "@/lib/platform/billing/invoice-copy";
import { taxInvoiceQrPlan } from "@/lib/platform/invoices/invoice-qr";
import { deriveMoney, leftoverPlaceholders, taxInvoiceTokens } from "@/lib/platform/invoices/tokens";
import type { PriceListTokenEnv } from "@/lib/platform/service-catalogue/price-list-token";
import type { InvoiceBusiness, InvoiceKind } from "@/lib/platform/invoices/tokens";
import { A8_V4_KINDS } from "@/lib/platform/invoices/native-v4-ids";

export type NativeV4ScenarioFixture = {
  business: InvoiceBusiness;
  kind: InvoiceKind;
  customerName: string;
  address: string;
  invoiceNumber: string;
  issueDate: string;
  amountExGst: string;
  workCompleted: string;
  recommendation: string;
  notes: string;
  dueDays: number;
};

export type NativeV4ScenarioPlan = {
  business: InvoiceBusiness;
  kind: InvoiceKind;
  termsUrl: string;
  showPriceListQr: boolean;
  priceListUrl: string | null;
  money: { ex: string; gst: string; inc: string };
  modules: readonly string[];
  fillCount: number;
  leftover: string[];
  paymentLines: string[];
};

const BRANDS: readonly InvoiceBusiness[] = ["emoro", "emporo"];

export function nativeV4TenScenarioFixtures(): NativeV4ScenarioFixture[] {
  return BRANDS.flatMap((business) => A8_V4_KINDS.map((kind) => ({
    business,
    kind,
    customerName: "Test Customer",
    address: "1 Test Street",
    invoiceNumber: business === "emoro" ? "TEST_INV_S801" : "TEST_INV_S802",
    issueDate: "2026-12-27",
    amountExGst: "123.45",
    workCompleted: "Synthetic isolated test work for the V4 Google Docs pipeline.",
    recommendation: "Monitor the synthetic fixture.",
    notes: "Synthetic notes only.",
    dueDays: 14,
  })));
}

/** Google Docs remains the authoritative editable Doc → PDF pipeline. */
export function planNativeV4Scenario(
  fixture: NativeV4ScenarioFixture,
  env: PriceListTokenEnv = {},
): NativeV4ScenarioPlan {
  const money = deriveMoney(fixture.amountExGst);
  if (!money) throw new Error("A verified ex-GST amount is required.");
  const qr = taxInvoiceQrPlan(fixture.kind, env);
  const modules = [
    "Notes",
    "Recommendation",
    "Investigative",
    "QA",
    "Additional On-Site Time",
    "Same-Visit Combined Work Discount",
    ...optionalModulesFor(fixture.kind),
  ];
  const tokens = taxInvoiceTokens({
    business: fixture.business,
    kind: fixture.kind,
    customerName: fixture.customerName,
    address: fixture.address,
    invoiceId: fixture.invoiceNumber,
    issueDate: fixture.issueDate,
    amountExGst: fixture.amountExGst,
    scopeArea: "Synthetic scope",
  });
  const filled = tokens.map((token) => `${token.token}=${token.value}`).join("\n");
  const stage = fixture.kind === "stage1" || fixture.kind === "stage2"
    ? stageScheduleFromEx(fixture.amountExGst, fixture.kind, { deposit: true, stage1: fixture.kind === "stage2" })
    : null;
  const paymentLines = fixture.kind === "deposit"
    ? [
      `Project Total (Excl. GST): ${money.ex}`,
      `Deposit (Excl. GST): ${money.halfEx}`,
      `GST (10%): ${money.halfGst}`,
      `Deposit (Incl. GST): ${money.halfInc}`,
      `Balance (Incl. GST): ${money.halfInc}`,
    ]
    : fixture.kind === "final"
      ? [
        `Subtotal (excl. GST): ${money.ex}`,
        `GST (10%): ${money.gst}`,
        `Total (incl. GST): ${money.inc}`,
        `Deposit already paid: ${money.halfInc}`,
        `Balance due: ${money.halfInc}`,
      ]
      : stage
        ? [
          `Project Total (Excl. GST): ${stage.project.ex}`,
          `GST (10%): ${stage.project.gst}`,
          `Total (Incl. GST): ${stage.project.inc}`,
          `Amount due now: ${stage.dueNowInc}`,
        ]
        : [
          `Subtotal (excl. GST): ${money.ex}`,
          `GST (10%): ${money.gst}`,
          `Total (incl. GST): ${money.inc}`,
        ];
  const fill = invoiceFillRequests({
    customerName: fixture.customerName,
    address: fixture.address,
    invoiceNumber: fixture.invoiceNumber,
    issueDate: fixture.issueDate,
    dueDate: fixture.issueDate,
    primaryObjective: fixture.workCompleted,
    tasks: [{ label: "Work", text: fixture.workCompleted }],
    recommendation: fixture.recommendation,
    notesMode: "keep",
    notesText: fixture.notes,
    keepRecommendation: true,
    keepCustomNote: true,
    kind: fixture.kind,
    business: fixture.business,
    scopeArea: "Synthetic scope",
    stage,
  });
  return {
    business: fixture.business,
    kind: fixture.kind,
    termsUrl: qr.termsUrl,
    showPriceListQr: qr.showPriceListQr,
    priceListUrl: qr.priceListUrl,
    money: { ex: money.ex, gst: money.gst, inc: money.inc },
    modules,
    fillCount: fill.length,
    leftover: leftoverPlaceholders(filled),
    paymentLines,
  };
}
