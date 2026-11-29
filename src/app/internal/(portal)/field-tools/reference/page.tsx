import Link from "next/link";
import { Suspense } from "react";
import { requireUser } from "@/lib/auth/current";
import { PortalFallback, PortalFrame } from "@/components/internal/portal-frame";
import { fieldConstants, UNVERIFIED_TAG } from "@/lib/field-tools/constants";

export const metadata = { title: "Code reference", robots: { index: false, follow: false } };

const entries = [
  {
    title: "Sanitary drain grades",
    tag: true,
    body: fieldConstants.sanitaryGrades.note,
    links: [
      ["VBA Part 2", fieldConstants.sanitaryGrades.source],
      ["BPC DR 03", fieldConstants.sanitaryGrades.also],
    ],
  },
  {
    title: "Minimum cover",
    tag: true,
    body: fieldConstants.coverDepths.note,
    links: [
      ["BPC DR 03", fieldConstants.coverDepths.source],
      ["VBA Part 2", fieldConstants.coverDepths.also],
    ],
  },
  {
    title: "Bedding",
    tag: true,
    body: `${fieldConstants.bedding.note} The drain calculator starts at ${fieldConstants.bedding.defaultMm} mm so it can be changed.`,
    links: [["SA technical note", fieldConstants.bedding.source]],
  },
  {
    title: "Inspection openings",
    tag: true,
    body: fieldConstants.inspectionOpenings.note,
    links: [["WA technical note", fieldConstants.inspectionOpenings.source]],
  },
  {
    title: "Stairs",
    tag: false,
    body: `${fieldConstants.stairs.edition}. ${fieldConstants.stairs.note} Risers in a flight: ${fieldConstants.stairs.flightRisers.min} to ${fieldConstants.stairs.flightRisers.max}.`,
    links: [["NCC 2022 Housing Provisions", fieldConstants.stairs.source]],
  },
  {
    title: "Hot water storage",
    tag: false,
    body: fieldConstants.hotWater.note,
    links: [
      ["Buyers guide", fieldConstants.hotWater.source],
      ["VBA Part 4", fieldConstants.hotWater.also],
    ],
  },
  {
    title: "Gas consumer piping",
    tag: true,
    body: fieldConstants.gasSizing.note,
    links: [
      ["Energy Safe toolkit", fieldConstants.gasSizing.source],
      ["AS/NZS 5601 changes", fieldConstants.gasSizing.also],
      ["Sizing method", fieldConstants.gasSizing.method],
    ],
  },
  {
    title: "Roof drainage",
    tag: true,
    body: fieldConstants.roofDrainage.note,
    links: [
      ["BPC RP 06", fieldConstants.roofDrainage.source],
      ["VBA Part 3", fieldConstants.roofDrainage.also],
    ],
  },
] as const;

export default function Page() {
  return (
    <Suspense fallback={<PortalFallback />}>
      <ReferencePage />
    </Suspense>
  );
}

async function ReferencePage() {
  const user = await requireUser();
  return (
    <PortalFrame email={user.email} name={user.name} showLogo={false}>
      <p className="text-sm">
        <Link href="/internal/field-tools" className="font-semibold text-brand-navy underline">
          Field tools
        </Link>
      </p>
      <h1 className="mt-3 text-2xl font-semibold text-brand-navy">Code reference</h1>
      <p className="mt-1 text-sm text-slate-600">
        Figures are only shown when a public source was quoted. A missing table stays out of the calculators.
      </p>
      <div className="mt-4 grid gap-3">
        {entries.map((entry) => (
          <section key={entry.title} className="rounded-2xl border border-slate-200 bg-white p-4">
            <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold text-brand-navy">
              {entry.title}
              {entry.tag ? (
                <span className="rounded-md border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-xs font-semibold text-amber-950">
                  {UNVERIFIED_TAG}
                </span>
              ) : null}
            </h2>
            <p className="mt-2 text-sm text-slate-700">{entry.body}</p>
            {entry.title === "Hot water storage" ? (
              <ul className="mt-2 space-y-1 text-sm text-slate-700">
                {fieldConstants.hotWater.rows.map((row) => (
                  <li key={row.bedrooms}>
                    {row.bedrooms} bedrooms: {row.litres}
                  </li>
                ))}
              </ul>
            ) : null}
            {entry.title === "Stairs" ? (
              <ul className="mt-2 space-y-1 text-sm text-slate-700">
                <li>
                  Other than spiral: riser {fieldConstants.stairs.tables.stairs.riser.min}–{fieldConstants.stairs.tables.stairs.riser.max} mm, going{" "}
                  {fieldConstants.stairs.tables.stairs.going.min}–{fieldConstants.stairs.tables.stairs.going.max} mm, 2R+G{" "}
                  {fieldConstants.stairs.tables.stairs.slope.min}–{fieldConstants.stairs.tables.stairs.slope.max} mm.
                </li>
                <li>
                  Spiral: riser {fieldConstants.stairs.tables.spiral.riser.min}–{fieldConstants.stairs.tables.spiral.riser.max} mm, going{" "}
                  {fieldConstants.stairs.tables.spiral.going.min}–{fieldConstants.stairs.tables.spiral.going.max} mm.
                </li>
              </ul>
            ) : null}
            <ul className="mt-2 space-y-1 text-sm">
              {entry.links.map(([label, href]) => (
                <li key={href}>
                  <a href={href} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand-navy underline">
                    {label}
                  </a>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </PortalFrame>
  );
}
