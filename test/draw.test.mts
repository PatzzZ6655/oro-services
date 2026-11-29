import assert from "node:assert/strict";
import test from "node:test";
import { PDFDocument } from "pdf-lib";
import { bendKind, countFittings } from "@/lib/draw/fittings";
import { deflectionDegrees, lengthMm, mmPerPixel, polylineLength, snapAngle } from "@/lib/draw/geometry";
import { lengthsOf, materialList } from "@/lib/draw/materials";
import { buildDrawingPdf } from "@/lib/draw/pdf";
import { drawingTitle, fittedSize, nextSaveDelay } from "@/lib/draw/model";
import { defaultGrade } from "@/lib/draw/standards";

const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));

test("two clicks and a typed distance set the scale, and a polyline sums its segments", () => {
  const scale = mmPerPixel({ x: 0, y: 0 }, { x: 100, y: 0 }, 1000);
  assert.equal(scale, 10);
  assert.equal(mmPerPixel({ x: 0, y: 0 }, { x: 0, y: 0 }, 1000), null);
  assert.equal(polylineLength([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }]), 150);
  assert.equal(lengthMm([{ x: 0, y: 0 }, { x: 100, y: 0 }], scale ?? 0), 1000);
});

test("shift locks a nearly horizontal point onto the 45 degree grid", () => {
  const snapped = snapAngle({ x: 0, y: 0 }, { x: 100, y: 10 }, true);
  assert.ok(Math.abs(snapped.y) < 1e-6);
  assert.ok(Math.abs(snapped.x - Math.hypot(100, 10)) < 1e-6);
  assert.deepEqual(snapAngle({ x: 0, y: 0 }, { x: 3, y: 4 }, false), { x: 3, y: 4 });
});

test("a right-angle bend is one 90 fitting and a branch is one junction", () => {
  const corner = deflectionDegrees({ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 });
  assert.ok(Math.abs(corner - 90) < 1e-6);
  assert.equal(bendKind(corner), "bend-90");
  assert.equal(bendKind(5), null);
  assert.equal(bendKind(45), "bend-45");
  const tally = countFittings(
    [
      { id: "main", service: "drainage", status: "new", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }] },
      { id: "branch", service: "drainage", status: "new", points: [{ x: 50, y: 0 }, { x: 50, y: 40 }] },
    ],
    [{ kind: "io", x: 0, y: 0 }],
    8,
  );
  assert.equal(tally.bends["bend-90"], 1);
  assert.equal(tally.junctions, 1);
  assert.equal(tally.symbols.io, 1);
  const joined = countFittings(
    [
      { id: "a", service: "water", status: "new", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] },
      { id: "b", service: "water", status: "new", points: [{ x: 100, y: 0 }, { x: 200, y: 0 }] },
    ],
    [],
    8,
  );
  assert.equal(joined.junctions, 0);
});

test("pipe metres round up to 6 m lengths and 100 mm and 65 mm grades match the config", () => {
  assert.equal(lengthsOf(0), 0);
  assert.equal(lengthsOf(6), 1);
  assert.equal(lengthsOf(6.01), 2);
  assert.equal(lengthsOf(0.2), 1);
  const hundred = defaultGrade(100);
  const sixtyFive = defaultGrade(65);
  assert.equal(hundred?.oneIn, 60);
  assert.equal(hundred?.percent, 1.65);
  assert.equal(sixtyFive?.oneIn, 40);
  assert.equal(sixtyFive?.percent, 2.5);
  const list = materialList(
    [
      { service: "drainage", status: "new", sizeMm: 100, material: "PVC DWV", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] },
      { service: "drainage", status: "existing", sizeMm: 100, material: "PVC DWV", points: [{ x: 0, y: 0 }, { x: 500, y: 0 }] },
    ],
    [{ id: "run", service: "drainage", status: "new", points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }] }],
    [],
    10,
    8,
  );
  assert.equal(list.rows.length, 1);
  assert.equal(list.rows[0]?.metres, 1);
  assert.equal(list.rows[0]?.lengths, 1);
  assert.equal(list.glue[0]?.tins, 1);
});

test("a drawing saves about every 20 seconds and plan images are fitted before storage", () => {
  assert.equal(nextSaveDelay(0), 20_000);
  assert.equal(nextSaveDelay(5_000), 15_000);
  assert.equal(nextSaveDelay(20_000), 0);
  assert.equal(nextSaveDelay(45_000), 0);
  assert.deepEqual(fittedSize(3200, 1600), { width: 1600, height: 800 });
  assert.deepEqual(fittedSize(400, 300), { width: 400, height: 300 });
  assert.equal(drawingTitle("  12 Smith Street  "), "12 Smith Street");
  assert.equal(drawingTitle("   "), "Untitled drawing");
});

test("the drawing PDF is two A3 landscape pages", async () => {
  const bytes = await buildDrawingPdf({
    png,
    company: "Emporo Plumbing",
    purpose: "Design",
    address: "1 Test Street",
    job: "TEST",
    drawnBy: "Pat",
    date: "2026-11-29",
    floor: "GF",
    northDeg: 0,
    scaleLabel: "100 px = 1 m",
    rows: [{ service: "drainage", serviceLabel: "Drainage", sizeMm: 100, material: "PVC DWV", metres: 1, lengths: 1 }],
    glue: [],
  });
  assert.equal(Buffer.from(bytes.subarray(0, 5)).toString(), "%PDF-");
  const pdf = await PDFDocument.load(bytes);
  assert.equal(pdf.getPageCount(), 2);
  const [width, height] = [pdf.getPage(0).getWidth(), pdf.getPage(0).getHeight()];
  assert.ok(Math.abs(width - 1190.55) < 1);
  assert.ok(Math.abs(height - 841.89) < 1);
});
