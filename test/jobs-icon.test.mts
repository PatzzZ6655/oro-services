import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { inflateSync } from "node:zlib";

const blue = [0x1e, 0x5b, 0xd8];

function pngSize(file: string): { png: Buffer; width: number; height: number } {
  const png = readFileSync(new URL(file, import.meta.url));
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(png[25], 2);
  assert.equal(png.includes(Buffer.from("tRNS")), false);
  return { png, width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

function corner(png: Buffer): number[] {
  let off = 8;
  const parts: Buffer[] = [];
  let width = 0;
  while (off < png.length) {
    const len = png.readUInt32BE(off);
    const type = png.subarray(off + 4, off + 8).toString();
    const data = png.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") width = data.readUInt32BE(0);
    else if (type === "IDAT") parts.push(data);
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(parts));
  return [raw[1], raw[2], raw[3]];
}

test("the Jobs home-screen icon is blue ORO JOBS and the other apps keep their icons", () => {
  for (const [file, size] of [
    ["../public/jobs/icons/apple-touch-icon-jobs.png", 180],
    ["../public/jobs/icons/icon-192-jobs.png", 192],
    ["../public/jobs/icons/icon-512-jobs.png", 512],
  ] as const) {
    const { png, width, height } = pngSize(file);
    assert.equal(width, size);
    assert.equal(height, size);
    assert.deepEqual(corner(png), blue);
  }
  const staff = pngSize("../public/internal/icons/apple-touch-icon.png");
  assert.equal(staff.width, 180);
  assert.notDeepEqual(corner(staff.png), blue);
  const site = readFileSync(new URL("../src/app/apple-icon.png", import.meta.url));
  assert.notEqual(site.equals(readFileSync(new URL("../public/jobs/icons/apple-touch-icon-jobs.png", import.meta.url))), true);
  const layout = readFileSync(new URL("../src/app/jobs/layout.tsx", import.meta.url), "utf8");
  const manifest = readFileSync(new URL("../public/jobs/manifest.webmanifest", import.meta.url), "utf8");
  const home = readFileSync(new URL("../src/components/jobs/home-screen.tsx", import.meta.url), "utf8");
  assert.match(layout, /\/jobs\/icons\/apple-touch-icon-jobs\.png/);
  assert.match(layout, /\/jobs\/icons\/icon-192-jobs\.png/);
  assert.match(layout, /\/jobs\/icons\/icon-512-jobs\.png/);
  assert.equal(layout.includes("/jobs/icons/apple-touch-icon.png"), false);
  assert.match(manifest, /icon-192-jobs\.png/);
  assert.match(manifest, /icon-512-jobs\.png/);
  assert.match(home, /apple-touch-icon-jobs\.png/);
  const staffLayout = readFileSync(new URL("../src/app/internal/layout.tsx", import.meta.url), "utf8");
  assert.match(staffLayout, /\/internal\/icons\/apple-touch-icon\.png/);
  assert.equal(staffLayout.includes("apple-touch-icon-jobs"), false);
});
