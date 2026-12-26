import { exGstFromIncCents } from "@/lib/platform/service-catalogue/money";
import { DEFAULT_ORG_ID, type ServiceCatalogueItem } from "@/lib/platform/service-catalogue/types";

/** Published partner range, matching the 22 Dec invoice: $550–$750 inc GST. */
export const LEAK_DETECTION_MIN_INC_GST_CENTS = 55000;
export const LEAK_DETECTION_MAX_INC_GST_CENTS = 75000;

/**
 * Curated default catalogue. Amounts are integer cents ex GST.
 * Plumbing figures follow the confirmed same-visit invoice pattern
 * ($300 / 1-hr, $180 / 30-min, $30 per extra 15 minutes).
 * Handyman is $80/hr. Specialist leak detection is $550–$750 inc GST.
 */
export const defaultServiceCatalogue: readonly ServiceCatalogueItem[] = [
  {
    serviceId: "emp-plumb-unclog-waste-basin",
    orgId: DEFAULT_ORG_ID,
    business: "emporo",
    tradeCategory: "plumbing",
    priceListWording:
      "Unclogging Waste & Basin Drain with O-Ring Replacement — 1-hour minimum $300.00 ex GST, additional on-site time $30.00 per 15 minutes.",
    quotationWording:
      "Attend to clear the blocked waste and basin drain, restore drainage, and replace the perished trap O-ring where required.",
    taxInvoiceWording: "Unclogging Waste & Basin Drain with O-Ring Replacement (1-hr Minimum)",
    standardRateExGstCents: 30000,
    billingUnit: "hour",
    indicativeRangeMinExGstCents: null,
    indicativeRangeMaxExGstCents: null,
    includedMinutes: 60,
    incrementMinutes: 15,
    additionalRateExGstCents: 3000,
    sameVisitEligible: true,
    gstApplicable: true,
    active: true,
    sortOrder: 10,
  },
  {
    serviceId: "emp-plumb-initial-leak-investigation",
    orgId: DEFAULT_ORG_ID,
    business: "emporo",
    tradeCategory: "plumbing",
    priceListWording:
      "Initial Water Leak Investigation & Pressure Testing — 30-minute minimum $180.00 ex GST, additional on-site time $30.00 per 15 minutes.",
    quotationWording:
      "Inspect accessible internal and external fittings and pressure-test the supply line. This attendance records the conditions found and does not locate a concealed leak.",
    taxInvoiceWording: "Initial Water Leak Investigation & Pressure Testing (30 mins Minimum)",
    standardRateExGstCents: 18000,
    billingUnit: "hour",
    indicativeRangeMinExGstCents: null,
    indicativeRangeMaxExGstCents: null,
    includedMinutes: 30,
    incrementMinutes: 15,
    additionalRateExGstCents: 3000,
    sameVisitEligible: true,
    gstApplicable: true,
    active: true,
    sortOrder: 20,
  },
  {
    serviceId: "emp-plumb-general-first-hour",
    orgId: DEFAULT_ORG_ID,
    business: "emporo",
    tradeCategory: "plumbing",
    priceListWording:
      "General Plumbing Labour — 1-hour minimum $300.00 ex GST, additional on-site time $30.00 per 15 minutes.",
    quotationWording: "Provide general plumbing labour for the listed repair or maintenance items during this attendance.",
    taxInvoiceWording: "General Plumbing Labour (1-hr Minimum)",
    standardRateExGstCents: 30000,
    billingUnit: "hour",
    indicativeRangeMinExGstCents: null,
    indicativeRangeMaxExGstCents: null,
    includedMinutes: 60,
    incrementMinutes: 15,
    additionalRateExGstCents: 3000,
    sameVisitEligible: true,
    gstApplicable: true,
    active: true,
    sortOrder: 30,
  },
  {
    serviceId: "emp-partner-specialist-leak-detection",
    orgId: DEFAULT_ORG_ID,
    business: "emporo",
    tradeCategory: "specialist_partner",
    priceListWording:
      "Specialist Electronic Leak Detection (partner contractor) — indicative range $550.00–$750.00 inc GST, depending on the detection equipment required.",
    quotationWording:
      "Engage a specialist electronic/acoustic leak detection contractor to pinpoint a concealed supply leak. Indicative fee $550.00–$750.00 inc GST. Remedial repair is quoted separately after the leak is located.",
    taxInvoiceWording: "Specialist Electronic Leak Detection (indicative range $550.00–$750.00 inc GST)",
    standardRateExGstCents: null,
    billingUnit: "indicative_range",
    indicativeRangeMinExGstCents: exGstFromIncCents(LEAK_DETECTION_MIN_INC_GST_CENTS),
    indicativeRangeMaxExGstCents: exGstFromIncCents(LEAK_DETECTION_MAX_INC_GST_CENTS),
    includedMinutes: null,
    incrementMinutes: 15,
    additionalRateExGstCents: null,
    sameVisitEligible: false,
    gstApplicable: true,
    active: true,
    sortOrder: 40,
  },
  {
    serviceId: "emb-handy-general-labour",
    orgId: DEFAULT_ORG_ID,
    business: "emoro",
    tradeCategory: "handyman",
    priceListWording:
      "Handyman Labour — $80.00 per hour ex GST, calculated in 15-minute increments ($20.00 per 15 minutes). Plumbing rates do not apply.",
    quotationWording:
      "Provide handyman labour for the listed maintenance items. Charged at $80.00 per hour ex GST in 15-minute increments.",
    taxInvoiceWording: "Handyman Labour",
    standardRateExGstCents: 8000,
    billingUnit: "hour",
    indicativeRangeMinExGstCents: null,
    indicativeRangeMaxExGstCents: null,
    includedMinutes: 60,
    incrementMinutes: 15,
    additionalRateExGstCents: 2000,
    sameVisitEligible: true,
    gstApplicable: true,
    active: true,
    sortOrder: 50,
  },
  {
    serviceId: "emb-handy-door-hardware",
    orgId: DEFAULT_ORG_ID,
    business: "emoro",
    tradeCategory: "handyman",
    priceListWording:
      "Door, Gate & Lock Hardware — handyman labour $80.00 per hour ex GST in 15-minute increments. Minor consumables $10.00 or less included, materials over $10.00 charged at cost plus 30%.",
    quotationWording:
      "Adjust, repair, or replace the listed door, gate, or lock hardware. Handyman labour is charged separately from plumbing.",
    taxInvoiceWording: "Door, Gate & Lock Hardware (Handyman)",
    standardRateExGstCents: 8000,
    billingUnit: "hour",
    indicativeRangeMinExGstCents: null,
    indicativeRangeMaxExGstCents: null,
    includedMinutes: 60,
    incrementMinutes: 15,
    additionalRateExGstCents: 2000,
    sameVisitEligible: true,
    gstApplicable: true,
    active: true,
    sortOrder: 60,
  },
];
