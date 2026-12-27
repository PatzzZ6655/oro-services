import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const jsQR = require("jsqr") as (
  data: Uint8ClampedArray,
  width: number,
  height: number,
) => { data: string } | null;

export type RasterPage = {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
};

function parsePpm(bytes: Buffer): RasterPage {
  const header = bytes.subarray(0, 80).toString("ascii");
  const match = /^P6\s+(\d+)\s+(\d+)\s+(\d+)\s/.exec(header);
  if (!match) throw new Error("PDF raster was not a PPM image.");
  const width = Number(match[1]);
  const height = Number(match[2]);
  const rgb = bytes.subarray(match[0].length);
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0, j = 0; i < width * height; i += 1, j += 3) {
    rgba[i * 4] = rgb[j] ?? 0;
    rgba[i * 4 + 1] = rgb[j + 1] ?? 0;
    rgba[i * 4 + 2] = rgb[j + 2] ?? 0;
    rgba[i * 4 + 3] = 255;
  }
  return { width, height, rgba };
}

/** Rasterize PDF pages at print scale. 72 dpi equals actual PDF point dimensions. */
export function rasterizePdfPages(pdf: Uint8Array, dpi = 72): RasterPage[] {
  const dir = mkdtempSync(join(tmpdir(), "a8-pdf-"));
  try {
    const input = join(dir, "invoice.pdf");
    writeFileSync(input, pdf);
    const pages: RasterPage[] = [];
    for (let index = 1; index < 20; index += 1) {
      const ppm = spawnSync("pdftoppm", ["-r", String(dpi), "-f", String(index), "-l", String(index), input], {
        encoding: "buffer",
        maxBuffer: 20_000_000,
      });
      if (ppm.status !== 0 || !ppm.stdout?.length) break;
      pages.push(parsePpm(Buffer.from(ppm.stdout)));
    }
    if (pages.length === 0) throw new Error("PDF raster produced no pages.");
    return pages;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function crop(page: RasterPage, x0: number, y0: number, width: number, height: number): RasterPage {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const src = ((y0 + y) * page.width + (x0 + x)) * 4;
      const dest = (y * width + x) * 4;
      rgba[dest] = page.rgba[src] ?? 0;
      rgba[dest + 1] = page.rgba[src + 1] ?? 0;
      rgba[dest + 2] = page.rgba[src + 2] ?? 0;
      rgba[dest + 3] = 255;
    }
  }
  return { width, height, rgba };
}

export function decodeQrPayloads(page: RasterPage): string[] {
  const found: string[] = [];
  const regions = [
    page,
    crop(page, Math.floor(page.width / 2), 0, Math.ceil(page.width / 2), page.height),
    crop(page, Math.floor(page.width * 0.55), Math.floor(page.height * 0.78), Math.floor(page.width * 0.45), Math.floor(page.height * 0.22)),
    crop(page, Math.floor(page.width * 0.64), Math.floor(page.height * 0.84), Math.floor(page.width * 0.16), Math.floor(page.height * 0.14)),
    crop(page, Math.floor(page.width * 0.78), Math.floor(page.height * 0.84), Math.floor(page.width * 0.2), Math.floor(page.height * 0.14)),
  ];
  for (const region of regions) {
    const decoded = jsQR(region.rgba, region.width, region.height);
    if (decoded?.data && !found.includes(decoded.data)) found.push(decoded.data);
  }
  return found;
}
