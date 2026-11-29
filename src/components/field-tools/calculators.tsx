"use client";

import { useState, type ReactNode } from "react";
import {
  addGst,
  bagCount,
  hypotenuse,
  inchesToMm,
  mmToInches,
  nearestFraction,
  paintLitres,
  parseInches,
  pipeFallMm,
  pipeInternalLitres,
  rectangleAreaM2,
  rectangularVolumeM3,
  removeGst,
  rightAngleDelta,
  stairCheck,
  triangle345,
} from "@/lib/field-tools/calculators";
import { Toolbox } from "@/components/field-tools/toolbox";
import { fieldConstants, UNVERIFIED_TAG, type StairKind } from "@/lib/field-tools/constants";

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

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4">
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

function RightAngleCard() {
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [measured, setMeasured] = useState("");
  const [multiple, setMultiple] = useState("1");
  const legsA = readNumber(a);
  const legsB = readNumber(b);
  const diagonal = hypotenuse(legsA ?? NaN, legsB ?? NaN);
  const measuredValue = measured.trim() ? readNumber(measured) : null;
  const delta = diagonal != null && measuredValue != null ? rightAngleDelta(legsA ?? NaN, legsB ?? NaN, measuredValue) : null;
  const scale = triangle345(readNumber(multiple) ?? NaN);
  return (
    <Card title="Right angle, 3-4-5">
      <NumberField id="ra-a" label="Side A" value={a} onChange={setA} />
      <NumberField id="ra-b" label="Side B" value={b} onChange={setB} />
      <NumberField id="ra-c" label="Measured diagonal (optional)" value={measured} onChange={setMeasured} />
      <Answer label="Hypotenuse">{diagonal == null ? "Enter both sides" : formatNumber(diagonal, 1)}</Answer>
      {delta != null && diagonal != null ? (
        <p className="text-sm text-slate-700">
          Measured diagonal is {formatNumber(Math.abs(delta), 1)} {delta === 0 ? "on" : delta > 0 ? "over" : "under"} the right angle
          {Math.abs(delta) / diagonal <= 0.005 ? " (within 0.5%)" : ""}.
        </p>
      ) : null}
      <NumberField id="ra-k" label="3-4-5 multiple" value={multiple} onChange={setMultiple} />
      <Answer label="3-4-5 lengths">
        {scale == null ? "Enter a multiple" : `${formatNumber(scale.three, 2)}, ${formatNumber(scale.four, 2)}, ${formatNumber(scale.five, 2)}`}
      </Answer>
    </Card>
  );
}

function InchCard() {
  const [inches, setInches] = useState("");
  const [mm, setMm] = useState("");
  const parsedInches = parseInches(inches);
  const mmValue = inchesToMm(parsedInches ?? NaN);
  const parsedMm = readNumber(mm);
  const inchValue = mmToInches(parsedMm ?? NaN);
  const fraction = inchValue == null ? null : nearestFraction(inchValue, 16);
  return (
    <Card title="Inches and millimetres">
      <label htmlFor="inch-in" className="block text-sm font-medium text-slate-800">
        Inches, including a fraction
        <input id="inch-in" value={inches} onChange={(event) => setInches(event.target.value)} placeholder="1 1/2" autoComplete="off" className={fieldClass} />
      </label>
      <Answer label="Millimetres">{mmValue == null ? "Enter inches, such as 1 1/2" : formatNumber(mmValue, 2)}</Answer>
      <NumberField id="inch-mm" label="Millimetres" value={mm} onChange={setMm} />
      <Answer label="Inches">
        {inchValue == null || fraction == null ? "Enter millimetres" : `${formatNumber(inchValue, 3)} in, nearest 1/16 is ${fraction.text}`}
      </Answer>
    </Card>
  );
}

function PipeFallCard() {
  const [length, setLength] = useState("");
  const [preset, setPreset] = useState("40");
  const [custom, setCustom] = useState("");
  const oneIn = preset === "custom" ? readNumber(custom) : Number(preset);
  const fall = pipeFallMm(readNumber(length) ?? NaN, oneIn ?? NaN);
  return (
    <Card title="Pipe fall">
      <p className="text-sm text-slate-600">
        {fieldConstants.sanitaryGrades.note} <Unverified />
      </p>
      <NumberField id="fall-length" label="Length (m)" value={length} onChange={setLength} />
      <fieldset>
        <legend className="text-sm font-medium text-slate-800">Gradient</legend>
        <div className="mt-2 grid grid-cols-4 gap-2">
          {[...fieldConstants.pipeGradientPresets.map((item) => ({ id: String(item.oneIn), label: item.label })), { id: "custom", label: "Custom" }].map((item) => (
            <label key={item.id} className="flex min-h-12 cursor-pointer items-center justify-center rounded-xl border border-slate-300 text-sm font-semibold has-[:checked]:border-brand-navy has-[:checked]:bg-slate-50 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-brand-navy">
              <input type="radio" name="fall-gradient" value={item.id} checked={preset === item.id} onChange={() => setPreset(item.id)} className="sr-only" />
              {item.label}
            </label>
          ))}
        </div>
      </fieldset>
      {preset === "custom" ? <NumberField id="fall-custom" label="1 in" value={custom} onChange={setCustom} /> : null}
      <Answer label="Fall">{fall == null ? "Enter a length and a gradient" : `${formatNumber(fall, 1)} mm (${formatNumber(fall / 1000, 3)} m)`}</Answer>
      <p className="text-sm">
        <a href={fieldConstants.sanitaryGrades.source} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand-navy underline">
          Source
        </a>
      </p>
    </Card>
  );
}

function ConcreteCard() {
  const [length, setLength] = useState("");
  const [width, setWidth] = useState("");
  const [depth, setDepth] = useState("");
  const [yieldM3, setYieldM3] = useState(String(fieldConstants.concreteBagYieldM3.defaultM3));
  const volume = rectangularVolumeM3(readNumber(length) ?? NaN, readNumber(width) ?? NaN, readNumber(depth) ?? NaN);
  const bags = volume == null ? null : bagCount(volume, readNumber(yieldM3) ?? NaN);
  return (
    <Card title="Concrete volume">
      <NumberField id="conc-l" label="Length (m)" value={length} onChange={setLength} />
      <NumberField id="conc-w" label="Width (m)" value={width} onChange={setWidth} />
      <NumberField id="conc-d" label="Depth (m)" value={depth} onChange={setDepth} />
      <NumberField id="conc-yield" label={`Yield per ${fieldConstants.concreteBagYieldM3.bagKg} kg bag (m³)`} value={yieldM3} onChange={setYieldM3} tag />
      <p className="text-sm text-slate-600">{fieldConstants.concreteBagYieldM3.note}</p>
      <Answer label="Volume">{volume == null ? "Enter length, width and depth" : `${formatNumber(volume, 3)} m³`}</Answer>
      <Answer label="Bags, rounded up">{bags == null ? "Enter the bag yield" : String(bags)}</Answer>
    </Card>
  );
}

function PaintCard() {
  const [length, setLength] = useState("");
  const [width, setWidth] = useState("");
  const [openings, setOpenings] = useState("");
  const [coats, setCoats] = useState("2");
  const [coverage, setCoverage] = useState(String(fieldConstants.paintCoverageM2PerLitre.defaultM2PerLitre));
  const gross = rectangleAreaM2(readNumber(length) ?? NaN, readNumber(width) ?? NaN);
  const openingValue = openings.trim() ? readNumber(openings) : 0;
  const net = gross == null || openingValue == null ? null : gross - openingValue;
  const litres = net == null || net < 0 ? null : paintLitres(net, readNumber(coats) ?? NaN, readNumber(coverage) ?? NaN);
  return (
    <Card title="Area and paint">
      <NumberField id="paint-l" label="Length (m)" value={length} onChange={setLength} />
      <NumberField id="paint-w" label="Width (m)" value={width} onChange={setWidth} />
      <NumberField id="paint-open" label="Openings to skip (m², optional)" value={openings} onChange={setOpenings} />
      <NumberField id="paint-coats" label="Coats" value={coats} onChange={setCoats} />
      <NumberField id="paint-cover" label="Coverage (m² per litre, per coat)" value={coverage} onChange={setCoverage} tag />
      <p className="text-sm text-slate-600">{fieldConstants.paintCoverageM2PerLitre.note}</p>
      <Answer label="Area">{gross == null ? "Enter length and width" : net != null && net < 0 ? "Openings are larger than the area" : `${formatNumber(net ?? gross, 2)} m²`}</Answer>
      <Answer label="Paint">
        {gross == null
          ? "Enter length and width"
          : net != null && net < 0
            ? "Openings are larger than the area"
            : litres == null
              ? "Enter coats and coverage"
              : `${formatNumber(litres, 2)} L`}
      </Answer>
    </Card>
  );
}

function PipeVolumeCard() {
  const [diameter, setDiameter] = useState("");
  const [length, setLength] = useState("");
  const litres = pipeInternalLitres(readNumber(diameter) ?? NaN, readNumber(length) ?? NaN);
  return (
    <Card title="Pipe internal volume">
      <p className="text-sm text-slate-600">Use the internal diameter. A nominal DN is often larger than the bore.</p>
      <NumberField id="pipe-d" label="Internal diameter (mm)" value={diameter} onChange={setDiameter} />
      <NumberField id="pipe-l" label="Length (m)" value={length} onChange={setLength} />
      <Answer label="Volume">{litres == null ? "Enter diameter and length" : `${formatNumber(litres, 2)} L`}</Answer>
    </Card>
  );
}

function GstCard() {
  const [amount, setAmount] = useState("");
  const [mode, setMode] = useState<"add" | "remove">("add");
  const value = readNumber(amount);
  const result = value == null ? null : mode === "add" ? addGst(value) : removeGst(value);
  return (
    <Card title="GST, 10%">
      <div className="grid grid-cols-2 gap-2">
        {(
          [
            ["add", "Add GST"],
            ["remove", "Remove GST"],
          ] as const
        ).map(([id, label]) => (
          <label key={id} className="flex min-h-12 cursor-pointer items-center justify-center rounded-xl border border-slate-300 text-sm font-semibold has-[:checked]:border-brand-navy has-[:checked]:bg-slate-50 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-brand-navy">
            <input type="radio" name="gst-mode" value={id} checked={mode === id} onChange={() => setMode(id)} className="sr-only" />
            {label}
          </label>
        ))}
      </div>
      <NumberField id="gst-amount" label={mode === "add" ? "Amount ex GST" : "Amount inc GST"} value={amount} onChange={setAmount} />
      <Answer label={mode === "add" ? "Inc GST" : "Ex GST"}>
        {result == null ? "Enter an amount" : result.toLocaleString("en-AU", { style: "currency", currency: "AUD" })}
      </Answer>
      <p className="text-sm">
        <a href={fieldConstants.gst.source} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand-navy underline">
          Source
        </a>
      </p>
    </Card>
  );
}

function StairCard() {
  const [kind, setKind] = useState<StairKind>("stairs");
  const [riser, setRiser] = useState("");
  const [going, setGoing] = useState("");
  const [count, setCount] = useState("");
  const countValue = count.trim() ? readNumber(count) : null;
  const countInvalid = count.trim().length > 0 && (countValue == null || !Number.isInteger(countValue));
  const checks = stairCheck(readNumber(riser) ?? NaN, readNumber(going) ?? NaN, kind, countInvalid ? null : countValue);
  return (
    <Card title="Stair rise and going">
      <p className="text-sm text-slate-600">{fieldConstants.stairs.note}</p>
      <label htmlFor="stair-kind" className="block text-sm font-medium text-slate-800">
        Stair type
        <select id="stair-kind" value={kind} onChange={(event) => setKind(event.target.value as StairKind)} className={fieldClass}>
          <option value="stairs">Stairs, other than spiral</option>
          <option value="spiral">Spiral</option>
          <option value="infrequent">Non-habitable room, used infrequently</option>
        </select>
      </label>
      <NumberField id="stair-r" label="Riser (mm)" value={riser} onChange={setRiser} />
      <NumberField id="stair-g" label="Going (mm)" value={going} onChange={setGoing} />
      <NumberField id="stair-n" label="Risers in the flight (optional)" value={count} onChange={setCount} />
      {countInvalid ? <p className="text-sm text-slate-600">Enter a whole number of risers, or leave the flight blank.</p> : null}
      {checks == null ? (
        <Answer label="Check">Enter the riser and going</Answer>
      ) : (
        <ul className="space-y-2">
          {checks.map((check) => (
            <li key={check.id} className="rounded-xl bg-slate-50 px-3 py-2 text-sm">
              <span className={`font-semibold ${check.pass ? "text-brand-navy" : "text-amber-900"}`}>{check.pass ? "Pass" : "Outside"}</span>
              <span className="text-slate-700">
                {" "}
                {check.label}: {formatNumber(check.value, 0)} (limit {check.min}–{check.max})
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="text-sm">
        <a href={fieldConstants.stairs.source} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand-navy underline">
          NCC 2022 source
        </a>
      </p>
    </Card>
  );
}

export function Calculators() {
  return (
    <section className="mt-8" aria-label="Calculators">
      <h2 className="text-lg font-semibold text-brand-navy">Calculators</h2>
      <p className="mt-1 text-sm text-slate-600">
        Worked out in the browser.{" "}
        <a href="/internal/field-tools/reference" className="font-semibold text-brand-navy underline">
          Code reference
        </a>
      </p>
      <div className="mt-3 grid gap-3">
        <RightAngleCard />
        <InchCard />
        <PipeFallCard />
        <ConcreteCard />
        <PaintCard />
        <PipeVolumeCard />
        <GstCard />
        <StairCard />
      </div>
      <Toolbox />
      <p className="mt-3 text-sm text-slate-600">
        Cover depths: not calculated. <Unverified />{" "}
        <a href={fieldConstants.coverDepths.source} target="_blank" rel="noopener noreferrer" className="font-semibold text-brand-navy underline">
          Source
        </a>
      </p>
    </section>
  );
}
