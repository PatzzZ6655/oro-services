import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("../src/app/internal/(portal)/page.tsx", import.meta.url), "utf8");
const headerSource = readFileSync(new URL("../src/components/internal/portal-frame.tsx", import.meta.url), "utf8");
const links = readFileSync(new URL("../src/lib/internal/portal-links.ts", import.meta.url), "utf8");

test("the staff header does not open the jobs app or the stock dashboard", () => {
  assert.equal(headerSource.includes("orosvc.com/jobs"), false);
  assert.equal(headerSource.includes("tape.orosvc.com"), false);
  assert.equal(source.includes("tape.orosvc.com"), false);
  assert.equal(links.includes("tape.orosvc.com"), false);
  assert.equal(source.includes("FieldJobTiles"), false);
  assert.equal(source.includes("www.orosvc.com/jobs"), false);
  assert.match(links, /href: "\/jobs"/);
  assert.match(links, /href: "\/jobs\/list"/);
});

test("the staff header can leave the portal without a homepage redirect", () => {
  const header = readFileSync(new URL("../src/components/internal/portal-frame.tsx", import.meta.url), "utf8");
  const home = readFileSync(new URL("../src/app/page.tsx", import.meta.url), "utf8");
  assert.match(header, /const publicHome = "https:\/\/www\.orosvc\.com\/"/);
  assert.match(header, /<a href=\{publicHome\}[\s\S]*<LogoImage/);
  assert.equal(header.includes(">Home<"), false);
  assert.equal((header.match(/href=\{publicHome\}/g) ?? []).length, 1);
  assert.match(header, /min-h-11[\s\S]*pointer-events-none h-10 w-auto/);
  assert.equal(home.includes('redirect("/internal")'), false);
  assert.equal(home.includes("redirect("), false);
});
