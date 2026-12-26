import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { GET as statusGet } from "@/app/jobs/api/quotes/online/status/route";
import { POST as mintPost } from "@/app/jobs/api/quotes/online/mint/route";
import { POST as withdrawPost } from "@/app/jobs/api/quotes/online/withdraw/route";
import { GET as publicGet } from "@/app/api/q/[token]/route";
import { requireJobsUser } from "@/lib/jobs-app/guard";

test("staff online-quotation APIs fail closed without a jobs session", async () => {
  const denied = await requireJobsUser(new Request("https://oro.example/jobs/api/quotes/online/mint", { method: "POST" }));
  assert.equal(denied?.status, 401);

  const mint = await mintPost(new Request("https://oro.example/jobs/api/quotes/online/mint", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ business: "emoro", quoteId: "Q1", recipientEmail: "a@example.com" }),
  }));
  assert.equal(mint.status, 401);

  const status = await statusGet(new Request("https://oro.example/jobs/api/quotes/online/status?id=missing"));
  assert.equal(status.status, 401);

  const withdraw = await withdrawPost(new Request("https://oro.example/jobs/api/quotes/online/withdraw", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ quoteLinkId: "missing" }),
  }));
  assert.equal(withdraw.status, 401);
});

test("staff quotation routes check auth before mint, inspect, or withdraw", () => {
  const mint = readFileSync(new URL("../src/app/jobs/api/quotes/online/mint/route.ts", import.meta.url), "utf8");
  const status = readFileSync(new URL("../src/app/jobs/api/quotes/online/status/route.ts", import.meta.url), "utf8");
  const withdraw = readFileSync(new URL("../src/app/jobs/api/quotes/online/withdraw/route.ts", import.meta.url), "utf8");
  assert.equal(mint.indexOf("requireJobsUser") < mint.indexOf("handleStaffMintQuote"), true);
  assert.equal(status.indexOf("requireJobsUser") < status.indexOf("handleStaffQuoteStatus"), true);
  assert.equal(withdraw.indexOf("requireJobsUser") < withdraw.indexOf("handleStaffWithdrawQuote"), true);
  assert.equal(mint.includes("sendGmail"), false);
  assert.equal(withdraw.includes("native-doc-v4"), false);
});

test("a public quotation lookup for an unknown token fails closed", async () => {
  const response = await publicGet(
    new Request("https://oro.example/api/q/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
    { params: Promise.resolve({ token: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }) },
  );
  assert.equal(response.status, 404);
  const body = await response.json() as { ok?: boolean; message?: string };
  assert.equal(body.ok, false);
  assert.equal(body.message, "This quotation link is not available.");
  assert.equal(response.headers.get("cache-control"), "no-store, private");
});

test("the public quotation page is unlisted and uncached", () => {
  const page = readFileSync(new URL("../src/app/q/[token]/page.tsx", import.meta.url), "utf8");
  const layout = readFileSync(new URL("../src/app/q/layout.tsx", import.meta.url), "utf8");
  const robots = readFileSync(new URL("../src/app/robots.ts", import.meta.url), "utf8");
  const config = readFileSync(new URL("../next.config.ts", import.meta.url), "utf8");
  const proxy = readFileSync(new URL("../src/proxy.ts", import.meta.url), "utf8");
  assert.match(page, /robots: \{ index: false, follow: false \}/);
  assert.match(layout, /index: false, follow: false/);
  assert.match(robots, /"\/q"/);
  assert.match(config, /source: "\/q\/:path\*"/);
  assert.match(config, /Cache-Control/);
  assert.match(proxy, /no-store, private/);
});
