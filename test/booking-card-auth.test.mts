import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { GET as publicGet } from "@/app/api/b/[token]/route";
import { POST as publicReschedule } from "@/app/api/b/[token]/reschedule/route";
import { POST as mintPost } from "@/app/jobs/api/bookings/card/mint/route";
import { GET as statusGet } from "@/app/jobs/api/bookings/card/status/route";
import { POST as updatePost } from "@/app/jobs/api/bookings/card/update-slot/route";
import { POST as reviewPost } from "@/app/jobs/api/bookings/card/review-reschedule/route";
import { POST as revokePost } from "@/app/jobs/api/bookings/card/revoke/route";
import { requireJobsUser } from "@/lib/jobs-app/guard";

test("staff booking-card APIs fail closed without a jobs session", async () => {
  const denied = await requireJobsUser(new Request("https://oro.example/jobs/api/bookings/card/mint", { method: "POST" }));
  assert.equal(denied?.status, 401);

  const mint = await mintPost(new Request("https://oro.example/jobs/api/bookings/card/mint", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ business: "emoro", jobId: "job-1", tenantEmail: "a@example.com", scheduledStart: "2026-12-28T09:00:00+11:00", scheduledEnd: "2026-12-28T10:00:00+11:00" }),
  }));
  assert.equal(mint.status, 401);

  const status = await statusGet(new Request("https://oro.example/jobs/api/bookings/card/status?id=missing"));
  assert.equal(status.status, 401);

  const update = await updatePost(new Request("https://oro.example/jobs/api/bookings/card/update-slot", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ bookingCardId: "missing" }),
  }));
  assert.equal(update.status, 401);

  const review = await reviewPost(new Request("https://oro.example/jobs/api/bookings/card/review-reschedule", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ bookingCardId: "missing", decision: "decline" }),
  }));
  assert.equal(review.status, 401);

  const revoke = await revokePost(new Request("https://oro.example/jobs/api/bookings/card/revoke", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ bookingCardId: "missing" }),
  }));
  assert.equal(revoke.status, 401);
});

test("staff booking-card routes check auth before mint, inspect, update, review, or revoke", () => {
  const mint = readFileSync(new URL("../src/app/jobs/api/bookings/card/mint/route.ts", import.meta.url), "utf8");
  const status = readFileSync(new URL("../src/app/jobs/api/bookings/card/status/route.ts", import.meta.url), "utf8");
  const update = readFileSync(new URL("../src/app/jobs/api/bookings/card/update-slot/route.ts", import.meta.url), "utf8");
  const review = readFileSync(new URL("../src/app/jobs/api/bookings/card/review-reschedule/route.ts", import.meta.url), "utf8");
  const revoke = readFileSync(new URL("../src/app/jobs/api/bookings/card/revoke/route.ts", import.meta.url), "utf8");
  assert.equal(mint.indexOf("requireJobsUser") < mint.indexOf("handleStaffMintBookingCard"), true);
  assert.equal(status.indexOf("requireJobsUser") < status.indexOf("handleStaffBookingCardStatus"), true);
  assert.equal(update.indexOf("requireJobsUser") < update.indexOf("handleStaffUpdateBookingSlot"), true);
  assert.equal(review.indexOf("requireJobsUser") < review.indexOf("handleStaffReviewBookingReschedule"), true);
  assert.equal(revoke.indexOf("requireJobsUser") < revoke.indexOf("handleStaffRevokeBookingCard"), true);
  assert.equal(mint.includes("sendGmail"), false);
  assert.equal(revoke.includes("native-doc-v4"), false);
});

test("a public booking lookup for an unknown token fails closed", async () => {
  const response = await publicGet(
    new Request("https://oro.example/api/b/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
    { params: Promise.resolve({ token: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }) },
  );
  assert.equal(response.status, 404);
  const body = await response.json() as { ok?: boolean; message?: string };
  assert.equal(body.ok, false);
  assert.equal(body.message, "This booking card is not available.");
  assert.equal(response.headers.get("cache-control"), "no-store, private");
});

test("a public reschedule for an unknown token fails closed without leaking other cards", async () => {
  const response = await publicReschedule(
    new Request("https://oro.example/api/b/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/reschedule", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slots: [{ start: "2026-12-29T09:00:00+11:00", end: "2026-12-29T10:00:00+11:00" }] }),
    }),
    { params: Promise.resolve({ token: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }) },
  );
  assert.equal(response.status, 404);
  const body = await response.json() as { ok?: boolean; message?: string };
  assert.equal(body.message, "This booking card is not available.");
});

test("the public booking card page is unlisted and uncached", () => {
  const page = readFileSync(new URL("../src/app/b/[token]/page.tsx", import.meta.url), "utf8");
  const layout = readFileSync(new URL("../src/app/b/layout.tsx", import.meta.url), "utf8");
  const robots = readFileSync(new URL("../src/app/robots.ts", import.meta.url), "utf8");
  const config = readFileSync(new URL("../next.config.ts", import.meta.url), "utf8");
  const proxy = readFileSync(new URL("../src/proxy.ts", import.meta.url), "utf8");
  assert.match(page, /robots: \{ index: false, follow: false \}/);
  assert.match(layout, /index: false, follow: false/);
  assert.match(robots, /"\/b"/);
  assert.match(config, /source: "\/b\/:path\*"/);
  assert.match(config, /no-store, private/);
  assert.match(proxy, /no-store, private/);
  assert.match(proxy, /\/api\/b\/:path\*/);
});
