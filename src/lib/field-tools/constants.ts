/** Figures used by the staff calculators. Confirmed numbers cite a public source.
 * Unconfirmed standard tables stay null so they are not treated as verified. */

export const UNVERIFIED_TAG = "unverified - check standard";

export const fieldConstants = {
  gst: {
    rate: 0.1,
    status: "confirmed",
    source: "https://www.ato.gov.au/businesses-and-organisations/gst-excise-and-indirect-taxes/gst",
    note: "Australian GST is 10 percent.",
  },
  inchToMm: {
    mm: 25.4,
    status: "confirmed",
    source: "https://www.nist.gov/pml/special-publication-811/nist-guide-si-appendix-b-conversion-factors",
    note: "The international inch is exactly 25.4 mm.",
  },
  stairs: {
    status: "confirmed",
    source:
      "https://ncc.abcb.gov.au/editions/ncc-2022/adopted/housing-provisions/11-safe-movement-and-access/part-112-stairway-and-ramp-construction",
    edition: "NCC 2022 Housing Provisions, clause 11.2.2, Tables 11.2.2a and 11.2.2b",
    note: "Housing Provisions limits for Class 1 and 10. Other classes may use Volume One. Check the ABCB page for a Victorian variation.",
    flightRisers: { min: 2, max: 18 },
    tables: {
      stairs: { riser: { min: 115, max: 190 }, going: { min: 240, max: 355 }, slope: { min: 550, max: 700 } },
      spiral: { riser: { min: 140, max: 220 }, going: { min: 210, max: 370 }, slope: { min: 590, max: 680 } },
      infrequent: { riser: { min: 130, max: 225 }, going: { min: 215, max: 355 }, slope: { min: 540, max: 700 } },
    },
  },
  sanitaryGrades: {
    status: "unconfirmed",
    values: null,
    source:
      "https://www.vba.vic.gov.au/plumbing/plumbing-regulatory-framework/updated-plumbing-and-drainage-standards-asnzs-3500-series/part-2-sanitary-plumbing-and-drainage",
    also: "https://www.bpc.vic.gov.au/resource-hub/practice-notes/dr-03-property-sewer-drains",
    note: "AS/NZS 3500.2 minimum grades by pipe size were not quoted from an official public source. Enter the gradient.",
  },
  coverDepths: {
    status: "unconfirmed",
    values: null,
    source:
      "https://www.bpc.vic.gov.au/resource-hub/practice-notes/dr-03-property-sewer-drains",
    also: "https://www.vba.vic.gov.au/plumbing/plumbing-regulatory-framework/updated-plumbing-and-drainage-standards-asnzs-3500-series/part-2-sanitary-plumbing-and-drainage",
    note: "Cover depths were not quoted from an official public source. This version does not calculate them.",
  },
  concreteBagYieldM3: {
    status: "unverified",
    defaultM3: 0.01,
    bagKg: 20,
    source: null,
    note: "A 20 kg pre-mix bag is often taken as about 0.01 m³. That yield is not in the standards pack. Check the bag.",
  },
  paintCoverageM2PerLitre: {
    status: "unverified",
    defaultM2PerLitre: 10,
    source: null,
    note: "Coverage depends on the product. 10 m² per litre per coat is a placeholder, not a standard.",
  },
  pipeGradientPresets: [
    { label: "1:40", oneIn: 40 },
    { label: "1:60", oneIn: 60 },
    { label: "1:100", oneIn: 100 },
  ],
  waterColumn: {
    kpaPerMetre: 9.80665,
    status: "physics",
    source: "https://www.nist.gov/pml/special-publication-330/nist-special-publication-330-section-2",
    note: "Standard gravity applied to a water column. This is not a pipe-friction or design-pressure table.",
  },
  hotWater: {
    status: "guidance",
    source: "https://www.energy.vic.gov.au/victorian-energy-upgrades/products/hot-water-system-discounts/hot-water-buyers-guide",
    also: "https://www.vba.vic.gov.au/plumbing/plumbing-regulatory-framework/updated-plumbing-and-drainage-standards-asnzs-3500-series/part-4-heated-water-services",
    note: "Victorian Government guidance for heat-pump and solar storage, sized by bedrooms. Not an AS/NZS 3500.4 minimum.",
    rows: [
      { bedrooms: "1–2", litres: "150–225 litres" },
      { bedrooms: "3", litres: "225–300 litres" },
      { bedrooms: "4 or more", litres: "More than 300 litres" },
    ],
  },
  bedding: {
    status: "unverified",
    defaultMm: 75,
    source: "https://www.energymining.sa.gov.au/__data/assets/pdf_file/0018/1419201/OTR-PAN-Bedding-of-trenches-for-sanitary-drainage-systems-June-2026.pdf",
    note: "SA Office of the Technical Regulator quotes 75 mm minimum bedding and surround. Victorian confirmation against the adopted AS/NZS 3500.2 is still needed.",
  },
  sheetSizes: {
    status: "unverified",
    plasterWidthM: 1.2,
    plasterLengthM: 2.4,
    tileWidthM: 0.3,
    tileLengthM: 0.6,
    wastePercent: 10,
    note: "Sheet and tile sizes and the waste allowance are trade placeholders, not a code minimum.",
  },
  gasSizing: {
    status: "method-only",
    values: null,
    source: "https://www.energysafe.vic.gov.au/industry-guidance/gas/gasfitters-toolkit",
    also: "https://www.energysafe.vic.gov.au/industry-guidance/gas/gasfitters-toolkit/asnzs-5601-changes",
    method: "https://www.nsw.gov.au/housing-and-construction/compliance-and-regulation/gasfitters/gas-standards-and-notes/sizing-a-consumer-gas-service",
    note: "AS/NZS 5601.1 Appendix F graphs were not copied. Enter the size you read from Appendix F or the manufacturer chart.",
  },
  roofDrainage: {
    status: "method-only",
    values: null,
    source: "https://www.bpc.vic.gov.au/resource-hub/practice-notes/rp-06-sizing-a-roof-catchment-drainage-system",
    also: "https://www.vba.vic.gov.au/plumbing/plumbing-regulatory-framework/updated-plumbing-and-drainage-standards-asnzs-3500-series/part-3-stormwater-drainage",
    note: "RP 06 sets the method. Rainfall, slope factor, gutter capacity and downpipe capacity are entered by you. No capacity table is stored here.",
  },
  inspectionOpenings: {
    status: "quoted-interstate",
    source: "https://www.wa.gov.au/system/files/2026-10/inspection_openings_for_drainage_october_2026.pdf",
    note: "Figures below are quoted by WA Building and Energy from AS/NZS 3500.2:2025. Clause 4.7.1(c) in that note is a WA variation. Confirm the Victorian wording before use.",
  },
} as const;

export type StairKind = keyof typeof fieldConstants.stairs.tables;
