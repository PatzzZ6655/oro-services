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

function corner(png: Buffer): number[] {
  let off = 8;
  const parts: Buffer[] = [];
  while (off < png.length) {
    const len = png.readUInt32BE(off);
    const type = png.subarray(off + 4, off + 8).toString();
    const data = png.subarray(off + 8, off + 8 + len);
    if (type === "IDAT") parts.push(data);
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(parts));
  return [raw[1], raw[2], raw[3]];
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
