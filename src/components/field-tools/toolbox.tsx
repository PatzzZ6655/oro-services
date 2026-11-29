"use client";

import { useState, type ReactNode } from "react";
import {
  beddingVolumeM3,
  catchmentLitresPerSecond,
  coverMetres,
  downstreamInvert,
  headFromKpa,
  hotWaterGuidance,
  kpaFromHead,
  kwToMjPerHour,
  litresPerMinute,
  pipeFallMm,
  roofPitch,
  sheetCount,
  unitsNeeded,
  velocityMs,
} from "@/lib/field-tools/calculators";
import { fieldConstants, UNVERIFIED_TAG } from "@/lib/field-tools/constants";

const fieldClass =
  "mt-1 w-full min-h-12 rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-navy";

function readNumber(text: string): number | null {
  const cleaned = text.trim();
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  return Number(cleaned);
}

function formatNumber(value: number, places: number): string {
  return value.toLocaleString("en-AU", { maximumFractionDigits: places });
}

function Unverified() {
  return (
    <span className="inline-flex items-center rounded-md border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-xs font-semibold text-amber-950">
      {UNVERIFIED_TAG}
    </span>
  );
}

function SourceLink({ href, children }: { href: string; children: string }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand-navy underline">
      {children}
    </a>
  );
}

function Card({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-4 rounded-2xl border border-slate-200 bg-white p-4">
      <h3 className="text-base font-semibold text-brand-navy">{title}</h3>
      <div className="mt-3 space-y-3">{children}</div>
    </section>
  );
}

function NumberField({
  id,
  label,
  value,
  onChange,
  tag = false,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  tag?: boolean;
}) {
  return (
    <label htmlFor={id} className="block text-sm font-medium text-slate-800">
      <span className="flex flex-wrap items-center gap-2">
        {label}
        {tag ? <Unverified /> : null}
      </span>
      <input id={id} inputMode="decimal" autoComplete="off" value={value} onChange={(event) => onChange(event.target.value)} className={fieldClass} />
    </label>
  );
}

function Answer({ label, children }: { label: string; children: ReactNode }) {
  return (
    <p className="rounded-xl bg-slate-50 px-3 py-2">
      <span className="block text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</span>
      <span className="mt-1 block text-lg font-semibold tabular-nums text-brand-navy">{children}</span>
    </p>
  );
}

function RoofPitchCard() {
  const [rise, setRise] = useState("");
  const [run, setRun] = useState("");
  const pitch = roofPitch(readNumber(rise) ?? NaN, readNumber(run) ?? NaN);
  return (
    <Card id="roof-pitch" title="Roof pitch">
      <p className="text-sm text-slate-600">Rise over run. Slope factors for roof drainage sit in RP 06 and are not stored here.</p>
      <NumberField id="pitch-rise" label="Rise" value={rise} onChange={setRise} />
      <NumberField id="pitch-run" label="Run" value={run} onChange={setRun} />
      <Answer label="Pitch">
        {pitch == null
          ? "Enter rise and run"
          : `${formatNumber(pitch.degrees, 1)}° · 1:${formatNumber(pitch.runPerRise, 2)} · ${formatNumber(pitch.percent, 1)}%`}
      </Answer>
    </Card>
  );
}

function SheetCard() {
  const sizes = fieldConstants.sheetSizes;
  const [area, setArea] = useState("");
  const [width, setWidth] = useState(String(sizes.plasterWidthM));
  const [length, setLength] = useState(String(sizes.plasterLengthM));
  const [waste, setWaste] = useState(String(sizes.wastePercent));
  const count = sheetCount(readNumber(area) ?? NaN, readNumber(width) ?? NaN, readNumber(length) ?? NaN, readNumber(waste) ?? NaN);
  return (
    <Card id="sheets" title="Tile and plaster sheets">
      <p className="text-sm text-slate-600">
        {sizes.note} <Unverified />
      </p>
      <NumberField id="sheet-area" label="Area (m²)" value={area} onChange={setArea} />
      <NumberField id="sheet-w" label="Sheet width (m)" value={width} onChange={setWidth} tag />
      <NumberField id="sheet-l" label="Sheet length (m)" value={length} onChange={setLength} tag />
      <NumberField id="sheet-waste" label="Waste (%)" value={waste} onChange={setWaste} tag />
      <Answer label="Sheets, rounded up">{count == null ? "Enter the area and the sheet size" : String(count)}</Answer>
    </Card>
  );
}

function FlowCard() {
  const [flow, setFlow] = useState("");
  const [diameter, setDiameter] = useState("");
  const [head, setHead] = useState("");
  const [pressure, setPressure] = useState("");
  const speed = velocityMs(readNumber(flow) ?? NaN, readNumber(diameter) ?? NaN);
  const fromHead = kpaFromHead(readNumber(head) ?? NaN);
  const fromPressure = headFromKpa(readNumber(pressure) ?? NaN);
  return (
    <Card id="flow" title="Flow and pressure">
      <p className="text-sm text-slate-600">{fieldConstants.waterColumn.note}</p>
      <NumberField id="flow-q" label="Flow (L/s)" value={flow} onChange={setFlow} />
      <NumberField id="flow-d" label="Internal diameter (mm)" value={diameter} onChange={setDiameter} />
      <Answer label="Velocity">{speed == null ? "Enter flow and diameter" : `${formatNumber(speed, 2)} m/s`}</Answer>
      <NumberField id="flow-head" label="Head (m)" value={head} onChange={setHead} />
      <Answer label="Static pressure">{fromHead == null ? "Enter a head" : `${formatNumber(fromHead, 1)} kPa`}</Answer>
      <NumberField id="flow-kpa" label="Pressure (kPa)" value={pressure} onChange={setPressure} />
      <Answer label="Head from pressure">{fromPressure == null ? "Enter a pressure" : `${formatNumber(fromPressure, 2)} m`}</Answer>
      <p className="text-sm">
        <SourceLink href={fieldConstants.waterColumn.source}>Gravity source</SourceLink>
      </p>
    </Card>
  );
}

function DrainCard() {
  const [length, setLength] = useState("");
  const [grade, setGrade] = useState("");
  const [upstream, setUpstream] = useState("");
  const [width, setWidth] = useState("");
  const [bedding, setBedding] = useState(String(fieldConstants.bedding.defaultMm));
  const [ngl, setNgl] = useState("");
  const [invert, setInvert] = useState("");
  const [diameter, setDiameter] = useState("");
  const [minCover, setMinCover] = useState("");
  const [sewer, setSewer] = useState("");
  const oneIn = readNumber(grade);
  const fallMm = pipeFallMm(readNumber(length) ?? NaN, oneIn ?? NaN);
  const downstream = fallMm == null ? null : downstreamInvert(readNumber(upstream) ?? NaN, fallMm / 1000);
  const sand = beddingVolumeM3(readNumber(length) ?? NaN, readNumber(width) ?? NaN, readNumber(bedding) ?? NaN);
  const cover = coverMetres(readNumber(ngl) ?? NaN, readNumber(invert) ?? NaN, readNumber(diameter) ?? NaN);
  const minimum = readNumber(minCover);
  const sewerInvert = readNumber(sewer);
  const pipeInvert = readNumber(invert);
  return (
    <Card id="drains" title="Drain and levels">
      <p className="text-sm text-slate-600">
        {fieldConstants.sanitaryGrades.note} <Unverified />
      </p>
      <NumberField id="drain-length" label="Trench length (m)" value={length} onChange={setLength} />
      <NumberField id="drain-grade" label="Minimum grade, 1 in" value={grade} onChange={setGrade} tag />
      <div className="grid grid-cols-3 gap-2">
        {fieldConstants.pipeGradientPresets.map((preset) => (
          <button
            key={preset.oneIn}
            type="button"
            className="min-h-12 rounded-xl border border-slate-300 text-sm font-semibold"
            onClick={() => setGrade(String(preset.oneIn))}
          >
            {preset.label}
          </button>
        ))}
      </div>
      <Answer label="Total fall">{fallMm == null ? "Enter length and a grade" : `${formatNumber(fallMm, 1)} mm (${formatNumber(fallMm / 1000, 3)} m)`}</Answer>
      <NumberField id="drain-up" label="Upstream invert (m RL)" value={upstream} onChange={setUpstream} />
      <Answer label="Downstream invert">
        {downstream == null ? "Enter the upstream invert" : `${formatNumber(downstream, 3)} m RL`}
      </Answer>
      <p className="text-sm text-slate-600">
        {fieldConstants.bedding.note} <Unverified />
      </p>
      <NumberField id="drain-width" label="Trench width (m)" value={width} onChange={setWidth} />
      <NumberField id="drain-bed" label="Bedding thickness (mm)" value={bedding} onChange={setBedding} tag />
      <Answer label="Bedding sand">{sand == null ? "Enter length, width and bedding thickness" : `${formatNumber(sand, 3)} m³`}</Answer>
      <NumberField id="drain-ngl" label="NGL (m RL)" value={ngl} onChange={setNgl} />
      <NumberField id="drain-invert" label="Pipe invert (m RL)" value={invert} onChange={setInvert} />
      <NumberField id="drain-dn" label="Pipe outside diameter (mm)" value={diameter} onChange={setDiameter} />
      <NumberField id="drain-cover" label="Minimum cover (m)" value={minCover} onChange={setMinCover} tag />
      <Answer label="Cover">
        {cover == null
          ? "Enter NGL, invert and diameter"
          : minimum == null
            ? `${formatNumber(cover, 3)} m. No minimum entered.`
            : `${formatNumber(cover, 3)} m. ${cover + 1e-9 >= minimum ? "Meets" : "Less than"} the cover you entered.`}
      </Answer>
      <NumberField id="drain-sewer" label="Sewer invert (m RL)" value={sewer} onChange={setSewer} />
      <Answer label="Pipe invert against sewer">
        {pipeInvert == null || sewerInvert == null
          ? "Enter both inverts"
          : pipeInvert + 1e-9 >= sewerInvert
            ? `${formatNumber(pipeInvert - sewerInvert, 3)} m above the sewer invert`
            : `${formatNumber(sewerInvert - pipeInvert, 3)} m below the sewer invert`}
      </Answer>
      <p className="text-sm">
        <SourceLink href={fieldConstants.sanitaryGrades.source}>Grade source</SourceLink>
        {" · "}
        <SourceLink href={fieldConstants.bedding.source}>Bedding source</SourceLink>
        {" · "}
        <SourceLink href={fieldConstants.coverDepths.source}>Cover source</SourceLink>
      </p>
    </Card>
  );
}

function HotWaterCard() {
  const [bedrooms, setBedrooms] = useState("3");
  const guidance = hotWaterGuidance(readNumber(bedrooms) ?? NaN);
  return (
    <Card id="hot-water" title="Hot water sizing">
      <p className="text-sm text-slate-600">{fieldConstants.hotWater.note}</p>
      <NumberField id="hws-beds" label="Bedrooms" value={bedrooms} onChange={setBedrooms} />
      <Answer label="Guidance tank size">{guidance == null ? "Enter the number of bedrooms" : `${guidance.label}: ${guidance.litres}`}</Answer>
      <ul className="space-y-1 text-sm text-slate-700">
        {fieldConstants.hotWater.rows.map((row) => (
          <li key={row.bedrooms}>
            {row.bedrooms} bedrooms: {row.litres}
          </li>
        ))}
      </ul>
      <p className="text-sm">
        <SourceLink href={fieldConstants.hotWater.source}>Buyers guide</SourceLink>
      </p>
    </Card>
  );
}

function GasCard() {
  const [kilowatts, setKilowatts] = useState("");
  const [megajoules, setMegajoules] = useState("");
  const [length, setLength] = useState("");
  const [size, setSize] = useState("");
  const fromKw = kwToMjPerHour(readNumber(kilowatts) ?? NaN);
  return (
    <Card id="gas" title="Gas pipe sizing">
      <p className="text-sm text-slate-600">
        {fieldConstants.gasSizing.note} <Unverified />
      </p>
      <NumberField id="gas-kw" label="Load (kW)" value={kilowatts} onChange={setKilowatts} />
      <Answer label="Load in MJ/h">{fromKw == null ? "Enter kilowatts, or type MJ/h below" : formatNumber(fromKw, 1)}</Answer>
      <NumberField id="gas-mj" label="Load from the chart (MJ/h)" value={megajoules} onChange={setMegajoules} />
      <NumberField id="gas-length" label="Measured length (m)" value={length} onChange={setLength} />
      <label htmlFor="gas-size" className="block text-sm font-medium text-slate-800">
        Size you read from Appendix F or the manufacturer chart
        <input id="gas-size" value={size} onChange={(event) => setSize(event.target.value)} autoComplete="off" className={fieldClass} />
      </label>
      <Answer label="Recorded size">
        {size.trim() && (megajoules.trim() || fromKw != null) && length.trim()
          ? `${size.trim()} for ${megajoules.trim() || formatNumber(fromKw ?? 0, 1)} MJ/h over ${length.trim()} m`
          : "Enter the load, length and the size from the chart"}
      </Answer>
      <p className="text-sm">
        <SourceLink href={fieldConstants.gasSizing.source}>Energy Safe toolkit</SourceLink>
        {" · "}
        <SourceLink href={fieldConstants.gasSizing.method}>Sizing method</SourceLink>
      </p>
    </Card>
  );
}

function BucketCard() {
  const [litres, setLitres] = useState("");
  const [seconds, setSeconds] = useState("");
  const rate = litresPerMinute(readNumber(litres) ?? NaN, readNumber(seconds) ?? NaN);
  return (
    <Card id="bucket" title="Bucket flow test">
      <p className="text-sm text-slate-600">Litres caught, divided by the seconds on the watch.</p>
      <NumberField id="bucket-l" label="Litres" value={litres} onChange={setLitres} />
      <NumberField id="bucket-s" label="Seconds" value={seconds} onChange={setSeconds} />
      <Answer label="Flow">{rate == null ? "Enter litres and seconds" : `${formatNumber(rate, 1)} L/min (${formatNumber(rate / 60, 2)} L/s)`}</Answer>
    </Card>
  );
}

function DownpipeCard() {
  const [area, setArea] = useState("");
  const [rain, setRain] = useState("");
  const [factor, setFactor] = useState("");
  const [gutter, setGutter] = useState("");
  const [downpipe, setDownpipe] = useState("");
  const flow = catchmentLitresPerSecond(readNumber(area) ?? NaN, readNumber(rain) ?? NaN, readNumber(factor) ?? NaN);
  const gutterCapacity = readNumber(gutter);
  const downpipeCapacity = readNumber(downpipe);
  const count = flow == null || downpipeCapacity == null ? null : unitsNeeded(flow, downpipeCapacity);
  return (
    <Card id="downpipes" title="Downpipes and gutters">
      <p className="text-sm text-slate-600">
        {fieldConstants.roofDrainage.note} <Unverified />
      </p>
      <NumberField id="dp-area" label="Roof plan area (m²)" value={area} onChange={setArea} />
      <NumberField id="dp-rain" label="Rainfall intensity (mm/h)" value={rain} onChange={setRain} tag />
      <NumberField id="dp-factor" label="Slope catchment factor" value={factor} onChange={setFactor} tag />
      <Answer label="Catchment flow">{flow == null ? "Enter area, rainfall and the factor" : `${formatNumber(flow, 2)} L/s`}</Answer>
      <NumberField id="dp-gutter" label="Gutter capacity from the standard (L/s)" value={gutter} onChange={setGutter} tag />
      <Answer label="Gutter">
        {flow == null || gutterCapacity == null
          ? "Enter the gutter capacity you read from RP 06"
          : gutterCapacity + 1e-9 >= flow
            ? "The capacity you entered covers this flow"
            : "The capacity you entered is below this flow"}
      </Answer>
      <NumberField id="dp-each" label="One downpipe capacity from the standard (L/s)" value={downpipe} onChange={setDownpipe} tag />
      <Answer label="Downpipes, rounded up">{count == null ? "Enter one downpipe’s capacity" : String(count)}</Answer>
      <p className="text-sm">
        <SourceLink href={fieldConstants.roofDrainage.source}>RP 06</SourceLink>
      </p>
    </Card>
  );
}

const toolboxLinks = [
  ["#roof-pitch", "Roof pitch"],
  ["#sheets", "Sheets"],
  ["#flow", "Flow and pressure"],
  ["#drains", "Drain and levels"],
  ["#hot-water", "Hot water"],
  ["#gas", "Gas pipe"],
  ["#bucket", "Bucket test"],
  ["#downpipes", "Downpipes"],
] as const;

export function Toolbox() {
  return (
    <div className="mt-3 grid gap-3">
      <nav aria-label="More calculators" className="flex flex-wrap gap-2">
        {toolboxLinks.map(([href, label]) => (
          <a key={href} href={href} className="rounded-full border border-slate-300 px-3 py-1 text-sm font-semibold text-brand-navy">
            {label}
          </a>
        ))}
      </nav>
      <RoofPitchCard />
      <SheetCard />
      <FlowCard />
      <DrainCard />
      <HotWaterCard />
      <GasCard />
      <BucketCard />
      <DownpipeCard />
    </div>
  );
}
