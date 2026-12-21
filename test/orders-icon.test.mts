import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { inflateSync } from "node:zlib";

function pngSize(file: string): { png: Buffer; width: number; height: number } {
  const png = readFileSync(new URL(file, import.meta.url));
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(png[25], 2);
  assert.equal(png.includes(Buffer.from("tRNS")), false);
  return { png, width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

function decodeRgb(png: Buffer): { width: number; height: number; rows: Buffer[] } {
  let off = 8;
  const parts: Buffer[] = [];
  let width = 0;
  let height = 0;
  while (off < png.length) {
    const len = png.readUInt32BE(off);
    const type = png.subarray(off + 4, off + 8).toString();
    const data = png.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
    } else if (type === "IDAT") parts.push(data);
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const stride = width * 3;
  const rows: Buffer[] = [];
  let cursor = 0;
  const paeth = (a: number, b: number, c: number) => {
    const pa = Math.abs(b - c);
    const pb = Math.abs(a - c);
    const pc = Math.abs(a + b - 2 * c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y += 1) {
    const filter = raw[cursor];
    cursor += 1;
    const row = Buffer.alloc(stride);
    const prev = rows[y - 1] ?? Buffer.alloc(stride);
    for (let i = 0; i < stride; i += 1) {
      const value = raw[cursor] ?? 0;
      cursor += 1;
      const left = i >= 3 ? row[i - 3]! : 0;
      const up = prev[i]!;
      const upLeft = i >= 3 ? prev[i - 3]! : 0;
      let next = value;
      if (filter === 1) next = (value + left) & 255;
      else if (filter === 2) next = (value + up) & 255;
      else if (filter === 3) next = (value + Math.floor((left + up) / 2)) & 255;
      else if (filter === 4) next = (value + paeth(left, up, upLeft)) & 255;
      row[i] = next;
    }
    rows.push(row);
  }
  return { width, height, rows };
}

function corner(png: Buffer): number[] {
  const { rows } = decodeRgb(png);
  return [rows[0]![0]!, rows[0]![1]!, rows[0]![2]!];
}

function inkBands(png: Buffer): Array<{ start: number; end: number; h: number; x0: number; x1: number; w: number }> {
  const { width, height, rows } = decodeRgb(png);
  const rowInfo: Array<{ count: number; x0: number; x1: number }> = [];
  for (let y = 0; y < height; y += 1) {
    let count = 0;
    let x0 = width;
    let x1 = -1;
    for (let x = 0; x < width; x += 1) {
      const i = x * 3;
      const red = rows[y]![i]!;
      const green = rows[y]![i + 1]!;
      const blue = rows[y]![i + 2]!;
      if (red < 80 && green < 90 && blue < 140) {
        count += 1;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
      }
    }
    rowInfo.push({ count, x0, x1 });
  }
  const bands: Array<{ start: number; end: number; h: number; x0: number; x1: number; w: number }> = [];
  let inBand = false;
  let start = 0;
  for (let y = 0; y < height; y += 1) {
    const row = rowInfo[y]!;
    if (row.count > 2 && !inBand) {
      inBand = true;
      start = y;
    }
    if ((row.count <= 2 || y === height - 1) && inBand) {
      const end = row.count <= 2 ? y - 1 : y;
      let x0 = width;
      let x1 = -1;
      for (let yy = start; yy <= end; yy += 1) {
        if (rowInfo[yy]!.x1 >= 0) {
          x0 = Math.min(x0, rowInfo[yy]!.x0);
          x1 = Math.max(x1, rowInfo[yy]!.x1);
        }
      }
      bands.push({ start, end, h: end - start + 1, x0, x1, w: x1 - x0 + 1 });
      inBand = false;
    }
  }
  return bands;
}

test("the Orders desktop icon is a white ORO ORDERS tile and Jobs keeps its own app", () => {
  for (const [file, size] of [
    ["../public/jobs/icons/apple-touch-icon-orders.png", 180],
    ["../public/jobs/icons/icon-192-orders.png", 192],
    ["../public/jobs/icons/icon-512-orders.png", 512],
  ] as const) {
    const { png, width, height } = pngSize(file);
    assert.equal(width, size);
    assert.equal(height, size);
    assert.deepEqual(corner(png), [255, 255, 255]);
  }

  const notes512 = inkBands(readFileSync(new URL("../public/jobs/note/icon-512.png", import.meta.url)));
  const orders512 = inkBands(readFileSync(new URL("../public/jobs/icons/icon-512-orders.png", import.meta.url)));
  assert.deepEqual(orders512[0], notes512[0]);
  assert.deepEqual(orders512[1], notes512[1]);
  assert.equal(orders512[2]?.start, notes512[2]?.start);
  assert.equal(orders512[2]?.w, notes512[2]?.w);
  assert.ok(Math.abs((orders512[2]?.h ?? 0) - (notes512[2]?.h ?? 0)) <= 1);

  const notes180 = inkBands(readFileSync(new URL("../public/jobs/note/apple-touch-icon.png", import.meta.url)));
  const orders180 = inkBands(readFileSync(new URL("../public/jobs/icons/apple-touch-icon-orders.png", import.meta.url)));
  assert.deepEqual(orders180[0], notes180[0]);
  assert.deepEqual(orders180[1], notes180[1]);
  assert.equal(orders180[2]?.start, notes180[2]?.start);
  assert.equal(orders180[2]?.end, notes180[2]?.end);
  assert.equal(orders180[2]?.w, notes180[2]?.w);

  const layout = readFileSync(new URL("../src/app/jobs/list/layout.tsx", import.meta.url), "utf8");
  const page = readFileSync(new URL("../src/app/jobs/list/page.tsx", import.meta.url), "utf8");
  const manifest = JSON.parse(readFileSync(new URL("../public/jobs/list/manifest.webmanifest", import.meta.url), "utf8")) as {
    name: string;
    short_name: string;
    start_url: string;
    scope: string;
    background_color: string;
    theme_color: string;
    icons: Array<{ src: string; sizes: string }>;
  };
  const jobsLayout = readFileSync(new URL("../src/app/jobs/layout.tsx", import.meta.url), "utf8");
  const jobsManifest = JSON.parse(readFileSync(new URL("../public/jobs/manifest.webmanifest", import.meta.url), "utf8")) as {
    name: string;
    start_url: string;
    icons: Array<{ src: string }>;
  };

  assert.match(layout, /applicationName: "ORO Orders"/);
  assert.match(layout, /manifest: "\/jobs\/list\/manifest\.webmanifest"/);
  assert.match(layout, /capable: true/);
  assert.match(layout, /title: "ORO Orders"/);
  assert.match(layout, /statusBarStyle: "default"/);
  assert.match(layout, /\/jobs\/icons\/apple-touch-icon-orders\.png/);
  assert.match(layout, /\/jobs\/icons\/icon-192-orders\.png/);
  assert.match(layout, /\/jobs\/icons\/icon-512-orders\.png/);
  assert.match(layout, /shortcut:/);
  assert.match(layout, /themeColor: "#ffffff"/);
  assert.equal(layout.includes("apple-touch-icon-jobs"), false);
  assert.equal(layout.includes("/jobs/manifest.webmanifest"), false);
  assert.match(page, /title: "Jobs"/);

  assert.equal(manifest.name, "ORO Orders");
  assert.equal(manifest.short_name, "ORO Orders");
  assert.equal(manifest.start_url, "/jobs/list");
  assert.equal(manifest.scope, "/jobs/list");
  assert.equal(manifest.background_color, "#ffffff");
  assert.equal(manifest.theme_color, "#ffffff");
  assert.deepEqual(
    manifest.icons.map((icon) => icon.src),
    ["/jobs/icons/icon-192-orders.png", "/jobs/icons/icon-512-orders.png"],
  );

  assert.equal(jobsManifest.name, "ORO Jobs");
  assert.equal(jobsManifest.start_url, "/jobs");
  assert.deepEqual(
    jobsManifest.icons.map((icon) => icon.src),
    ["/jobs/icons/icon-192-jobs.png", "/jobs/icons/icon-512-jobs.png"],
  );
  assert.match(jobsLayout, /\/jobs\/icons\/apple-touch-icon-jobs\.png/);
  assert.match(jobsLayout, /manifest: "\/jobs\/manifest\.webmanifest"/);
  assert.equal(jobsLayout.includes("orders"), false);
  assert.equal(readFileSync(new URL("../public/jobs/icons/icon-orders.svg", import.meta.url), "utf8").includes("ORDERS"), true);
});
