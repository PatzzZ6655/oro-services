# Field calculator figures — sources and confirmation status

Research date: 29 November 2026 (Australia/Sydney, AEDT, UTC+11).

The Plumbing Code of Australia (NCC Volume 3) adopts AS/NZS 3500 and AS/NZS 5601 as deemed-to-satisfy documents. The full text of those standards is paywalled. This pack therefore records:

- **Confirmed** — a figure or method taken from an official or authoritative public source (ABCB/NCC, a state building or plumbing regulator technical note, or a Victorian Government page).
- **Method confirmed, tables paywalled** — the official source says which clause, appendix or practice note to follow, but the numerical tables themselves were not available to quote from an official public page.
- **Unconfirmed** — widely cited industry figures that were **not** verified from an official public source in this pass. Do not hard-code these into a calculator as if they were confirmed.

Victoria’s building and plumbing regulator is now the **Building and Plumbing Commission (BPC)** (formerly the Victorian Building Authority). Practice-note landing pages live at [bpc.vic.gov.au](https://www.bpc.vic.gov.au/). Direct PDF downloads from those sites returned HTTP 403 to a non-browser client on 29 November 2026, so numerical examples inside the PDFs were not extracted. The landing pages themselves are official and are cited for the method.

Nothing in this file is a substitute for the current standard, the PCA, or a licensed plumber’s design.

---

## 1. AS/NZS 3500.2 — sanitary drainage: minimum grades by pipe size

**Status: unconfirmed (tables not quoted from an official public source).**

The current Victorian reference is AS/NZS 3500.2 as adopted by the Plumbing Code of Australia. BPC/VBA publishes an overview of the 2025 updates at:

- https://www.vba.vic.gov.au/plumbing/plumbing-regulatory-framework/updated-plumbing-and-drainage-standards-asnzs-3500-series/part-2-sanitary-plumbing-and-drainage

That page does not publish the minimum-grade table. The Standards Australia preview of AS/NZS 3500.2:2025 did not return usable table text when fetched.

Industry calculators commonly quote a table along the lines of DN65 / DN80 at 2.50% (1:40) and DN100 at 1.65% (about 1:60), with flatter minima for larger pipes. **Those numbers are not confirmed here** and must not be treated as verified. The later coding agent, or Pat, should confirm the current Table from a licensed copy of AS/NZS 3500.2 (Victoria’s adopted edition) or from a BPC practice note that reproduces it, before any grade calculator is shipped.

**Related official pages (method only):**

- BPC DR 03 *Property sewer drains* (practice note landing page, published 9 June 2023): https://www.bpc.vic.gov.au/resource-hub/practice-notes/dr-03-property-sewer-drains
- South East Water *Sewer Servicing Guide* refers installers to AS/NZS 3500.2 for property drains, but the copy fetched is still titled against the 2003 edition and does not reprint the grade table: https://southeastwater.com.au/content/dam/web/building-and-development/standards/SewerServicingGuide.pdf

---

## 2. AS/NZS 3500.2 — minimum cover depths (driveways and elsewhere)

**Status: unconfirmed (tables not quoted from an official public source).**

Cover depths (commonly discussed as different minima under vehicular areas versus elsewhere, and sometimes different for cast/ductile iron versus other materials) sit in AS/NZS 3500.2 and were not reproduced on an official public page that could be fetched in this pass.

Do not invent cover figures for the calculator. Confirm from the adopted standard or a BPC/water-authority technical note that quotes the current table, and record the location class (under buildings, under driveways / trafficable areas, elsewhere) exactly as the standard does.

**Related official pages:**

- BPC DR 03: https://www.bpc.vic.gov.au/resource-hub/practice-notes/dr-03-property-sewer-drains
- VBA/BPC Part 2 overview: https://www.vba.vic.gov.au/plumbing/plumbing-regulatory-framework/updated-plumbing-and-drainage-standards-asnzs-3500-series/part-2-sanitary-plumbing-and-drainage

---

## 3. AS/NZS 3500.2 — bedding and overlay depths

**Status: confirmed from an authoritative secondary source (South Australian Office of the Technical Regulator), with the caveat that it is not a Victorian BPC note.**

Source: Office of the Technical Regulator (SA), *Bedding of trenches for sanitary drainage systems*, Plumbing Advisory Note, issued 4 June 2026:

- https://www.energymining.sa.gov.au/__data/assets/pdf_file/0018/1419201/OTR-PAN-Bedding-of-trenches-for-sanitary-drainage-systems-June-2026.pdf

The note states that sanitary drainage must meet the PCA, that the deemed-to-satisfy document is AS/NZS 3500.2, and that normative trench bedding requirements are those in the standard. Figures quoted from that note:

- Minimum compacted pipe bedding material thickness: **75 mm**.
- The sanitary drain shall be surrounded with **not less than 75 mm** of compacted sand or fine-grained soil, with no hard-edged object against any pipe or fitting.
- Pipe support and pipe overlay material shall not be inferior to the pipe bedding material.
- In stable soils, drains may be supported on the undisturbed trench base if it is free of rocks and tree roots, or laid on bedding material (or similar recycled material) of nominal size **7–10 mm**, or on cement mortar (1 part Portland cement to 4 parts sand by volume).
- In clay, rock, shale, gravel or ground containing hard objects, drains shall be supported on bedding material placed in the trench.
- If the grade is greater than **20% (1:5)**, cement mortar bedding shall be at least **50 mm** deep below the pipe barrel, not less than **75 mm** wide, not closer than **20 mm** to flexible joints, and pipes supported at not greater than **1500 mm** centres before placing the mortar.
- Free-running sand, if used, must pass a **2 mm** sieve and must not contain clay, organic or other deleterious materials.
- Backfill shall be free from builder’s waste, bricks, concrete, rocks or hard matter larger than **25 mm**, and soil lumps larger than **75 mm**.
- In filled, unstable or water-charged ground, support and bedding shall be designed for the ground conditions.
- Appendix G of AS/NZS 3500.2 is **informative only** for Class 1 buildings and does not override normative clauses.

OTR also *recommends* (not a mandatory clause) 7–10 mm screenings, which self-compact, installed up to 200 mm deep (other bedding materials 100 mm maximum depth). Treat that recommendation as guidance from SA OTR, not as a confirmed AS/NZS mandatory limit.

**Victorian confirmation still needed.** BPC publishes DR 07 *Bedding site stormwater drains* (stormwater, not sanitary) at:

- https://www.bpc.vic.gov.au/resource-hub/practice-notes/dr-07-bedding-site-stormwater-drains

The PDF could not be downloaded (HTTP 403) in this pass, so its figures were not extracted. Ask Pat or a licensed plumber to confirm that the SA OTR 75 mm sanitary bedding/surround figures match Victoria’s adopted AS/NZS 3500.2 edition before locking a calculator.

---

## 4. AS/NZS 3500.2 — inspection opening (IO) spacing and locations

**Status: confirmed from an authoritative secondary source (Western Australian Building and Energy technical note citing AS/NZS 3500.2:2025), with a documented WA variation.**

Source: Government of Western Australia, Department of Local Government, Industry Regulation and Safety (Building and Energy), *Inspection openings for drainage*, Technical Note, version 4 October 2026:

- https://www.wa.gov.au/system/files/2026-10/inspection_openings_for_drainage_october_2026.pdf

The note quotes AS/NZS 3500.2:2025 clause 4.7.1, **except that clause 4.7.1(c) is replaced by a WA variation in Schedule 11 of the Plumbing Code of Australia**. Figures and locations quoted from that note:

From AS/NZS 3500.2:2025 clause 4.7.1 (as restated; item (c) is the WA variation):

- (a) Outside a building, not further than **2.5 m** along each branch drain connecting one or more water closets or slop hoppers.
- (b) At intervals of **not more than 30 m**, with a **minimum of one inspection opening on each main drain**.
- (c) On the downstream end of any branch drain that exits a building, between the building and the junction into the main drain — **this (c) is a WA PCA Schedule 11 variation, not the unvaried national clause**.
- (d) On the downstream end of the drain where any drain passes under a building, except where waste fixtures only are concerned.
- (e) If any new section of drain is connected to an existing drain.
- (f) Immediately at or upstream of the upper bend of a jump-up.

From clause 4.7.4 (raised inspection openings):

- At least one inspection opening shall be raised to finished surface level on each main drain.
- Where raised to finished surface level, IOs shall have airtight removable caps and be protected by a cover so that no traffic or structural loads are transmitted to the drain.

From clause 4.7.2 (size):

- The same size as the drain for IOs up to DN 150; and
- Not less than DN 150 for drains larger than DN 150.

From clause 4.7.3, IOs may be inspection branches or square junctions, inspection chambers (clause 4.8), or reflux valves. Maintenance shafts may be used; they are required in multi-unit developments by clause 14.2.2, although inspection chambers may be used as an alternative.

**Victorian confirmation still needed** for item (c) and for any Victorian PCA variation. Do not apply the WA variation automatically in a Victorian calculator. Confirm the unvaried 4.7.1 wording, and any Victorian Schedule variation, from the PCA as adopted in Victoria or from a BPC note.

---

## 5. AS/NZS 3500.3 — gutter and downpipe sizing method

**Status: method confirmed from BPC practice note landing page; worked figures in the PDF were not extracted.**

BPC practice note **RP 06 *Sizing a roof catchment drainage system*** (Version 2.0, published 4 May 2023) is the official Victorian guidance for sizing a complete roof drainage system to AS/NZS 3500.3. The landing page states that it covers the steps required, a design example, typical installation types, and how to calculate roof sizing:

- https://www.bpc.vic.gov.au/resource-hub/practice-notes/rp-06-sizing-a-roof-catchment-drainage-system

Related official notes:

- RP 02 *Box Gutters* (Version 4.0, published 1 August 2023): https://www.bpc.vic.gov.au/resource-hub/practice-notes/rp-02-box-gutters
- VBA/BPC Part 3 overview: https://www.vba.vic.gov.au/plumbing/plumbing-regulatory-framework/updated-plumbing-and-drainage-standards-asnzs-3500-series/part-3-stormwater-drainage

The RP 06 PDF itself could not be downloaded (HTTP 403) in this pass, so the worked rainfall-intensity, catchment-factor, gutter and downpipe tables were not copied. The calculator should follow RP 06 and AS/NZS 3500.3 (typically: select the 5% AEP 5-minute rainfall intensity for the site, apply the roof-slope catchment factor, size eaves/box gutters and downpipes from the standard’s figures/tables, and provide overflow). **Do not invent the numerical tables.** Extract them from the RP 06 PDF (it is a public official document) or from a licensed copy of AS/NZS 3500.3 once those files can be opened, and mark them confirmed at that point.

---

## 6. AS/NZS 5601 — gas pipe sizing method

**Status: method confirmed from official sources; sizing graphs and tables are paywalled.**

Energy Safe Victoria requires gas installations to follow AS/NZS 5601. Official Victorian and interstate regulator pages state that consumer piping is sized using **AS/NZS 5601.1 Appendix F** (a normative appendix), which provides flow graphs and tables based on the Churchill friction-factor equation. Alternatives allowed by the standard, as restated by Building Commission NSW (advisory note 04/2023, January 2023), are:

- the pipe sizing methodology in Appendix F; or
- pipe sizing tables or calculations provided by the pipe manufacturer; or
- formulae that achieve the outcomes of clause 2.2.3.2(a).

Multilayer pipe is not fully covered by Appendix F tables (dimensional differences). It must be sized and installed to the manufacturer’s instructions. Building Commission NSW also restates that multilayer gas pipe cannot be installed above ground external to the building, and that consumer piping external to the building shall be metallic and extend at least 1 m into the building — **confirm whether the same installation limits apply unvaried in Victoria** before encoding them.

Sources:

- https://www.energysafe.vic.gov.au/industry-guidance/gas/gasfitters-toolkit
- https://www.energysafe.vic.gov.au/industry-guidance/gas/gasfitters-toolkit/asnzs-5601-changes
- https://www.nsw.gov.au/housing-and-construction/compliance-and-regulation/gasfitters/gas-standards-and-notes/sizing-a-consumer-gas-service

**Do not invent pipe-sizing tables.** A Victorian calculator should either walk the user through Appendix F (with the user supplying the chart values) or use manufacturer charts for multilayer pipe, and should not pretend to replace the standard.

---

## 7. NCC stair rise and going limits

**Status: confirmed from the official NCC 2022 Housing Provisions (ABCB).**

Source: NCC 2022, ABCB Housing Provisions, Part 11.2 *Stairway and ramp construction*, clause 11.2.2 and Tables 11.2.2a and 11.2.2b:

- https://ncc.abcb.gov.au/editions/ncc-2022/adopted/housing-provisions/11-safe-movement-and-access/part-112-stairway-and-ramp-construction

These limits apply to the Housing Provisions (Class 1 and 10 and related situations covered by Volume Two / the Housing Provisions). Other classes may use Volume One provisions — do not assume these numbers apply to every building class.

From 11.2.2(1):

- Not more than **18** and not fewer than **2** risers in each flight.
- Goings (G), risers (R) and the slope relationship (2R + G) must comply with Table 11.2.2a, except as permitted for infrequent non-habitable rooms and for winders.
- Adjacent risers or adjacent goings may vary by not more than **5 mm**; the largest and smallest riser (or going) in a flight may vary by not more than **10 mm**.
- Risers must not have openings that would allow a **125 mm** sphere to pass through between the treads.
- Treads must be of solid construction (not mesh or other perforated material) if the stairway is more than **10 m** high or connects more than **3** storeys.

**Table 11.2.2a — riser and going dimensions (mm)**

| Stair type | Riser (R) max | Riser (R) min | Going (G) max | Going (G) min | 2R+G max | 2R+G min |
|---|---:|---:|---:|---:|---:|---:|
| Stairs (other than spiral) | 190 | 115 | 355 | 240 | 700 | 550 |
| Spiral | 220 | 140 | 370 | 210 | 680 | 590 |

**Table 11.2.2b — stairways serving non-habitable rooms used infrequently (mm)**

| Riser max | Riser min | Going max | Going min | 2R+G max | 2R+G min |
|---:|---:|---:|---:|---:|---:|
| 225 | 130 | 355 | 215 | 700 | 540 |

Other confirmed figure from the same Part: landings must be not less than **750 mm** long (or **600 mm** for those infrequent non-habitable-room stairs), with a gradient not steeper than **1:50**. Measurement of going on tapered and spiral treads must follow 11.2.2(4) and the official figures.

Check for a Victorian variation on the ABCB page (the published page includes a “State variations” control) before shipping a Victoria-only calculator. NCC 2022 was the adopted edition on the official page fetched on 29 November 2026; confirm whether a later NCC edition has been adopted in Victoria at build time.

---

## 8. Typical hot water service (HWS) sizing guidance

**Status: confirmed as Victorian Government guidance for household heat-pump and solar storage systems — not a mandatory AS/NZS 3500.4 table.**

Source: Department of Energy, Environment and Climate Action, *Hot water system buyers guide*, page last updated 14 October 2026:

- https://www.energy.vic.gov.au/victorian-energy-upgrades/products/hot-water-system-discounts/hot-water-buyers-guide

The page recommends sizing by **number of bedrooms** (because occupancy can change over a 10–15 year system life) and says a qualified technician should size and install the system. Recommended tank sizes for heat-pump and solar water heaters:

| Number of bedrooms | Recommended tank size |
|---|---|
| 1–2 | 150–225 litres |
| 3 | 225–300 litres |
| 4 or more | More than 300 litres |

The same page says to consider a larger system than the recommendation if, for example, there are multiple people per room, long or frequent showers, inefficient showerheads, consecutive or simultaneous showers, regular baths, large spas, or plumbed hot water to a clothes washer or dishwasher. Some solar systems may benefit from larger tanks.

This is **guidance for VEU-eligible heat-pump and solar storage systems**, not a substitute for AS/NZS 3500.4 design, manufacturer recovery-rate data, or instantaneous (continuous-flow) sizing. VBA/BPC Part 4 overview (no sizing table on the page):

- https://www.vba.vic.gov.au/plumbing/plumbing-regulatory-framework/updated-plumbing-and-drainage-standards-asnzs-3500-series/part-4-heated-water-services

---

## What Pat (or the later coding agent) still needs to confirm

1. **AS/NZS 3500.2 minimum grades by DN** — obtain the current Victorian adopted table from a licensed copy or a BPC note that reprints it. Do not ship unofficial calculator values.
2. **AS/NZS 3500.2 cover depths** — same as above, including the location classes (driveway / trafficable, elsewhere, under buildings, material type).
3. **Bedding** — confirm the SA OTR 75 mm bedding/surround figures against Victoria’s adopted 3500.2 and, if possible, extract BPC DR 07 for stormwater bedding.
4. **Inspection openings** — confirm clause 4.7.1 in Victoria, including whether any PCA state variation applies (do not use the WA Schedule 11 variation automatically).
5. **AS/NZS 3500.3 gutter/downpipe tables** — open the official RP 06 PDF and copy the method and worked tables from that document.
6. **AS/NZS 5601.1 Appendix F** — decide whether the staff calculator will walk through the official method or only link to ESV / the standard; do not invent pipe graphs.
7. **NCC stairs** — confirm the adopted NCC edition and any Victorian variation at the time the page is built.
8. **HWS** — keep the energy.vic.gov.au table labelled as typical government guidance, not a plumbing-standard minimum.

