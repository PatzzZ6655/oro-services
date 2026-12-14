import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { leaveFinishSms } from "@/lib/platform/leave/sms-text";

const jobId = "43091037f9ca81c29f1ece8e773b1dc2";
const address = "Unit 3/936 Station St, Box Hill North VIC 3129";

test("the finish text is the job complete message, not the depart message", () => {
  const now = new Date("2026-12-14T05:32:00.000Z");
  const plain = leaveFinishSms({
    name: "Alysha McKinnon",
    business: "emoro",
    address,
    jobId,
    includeVoucher: false,
    now,
  });
  assert.match(plain, /^Hi Alysha,\n\nThe works at Unit 3\/936 Station St, Box Hill North are now complete\./);
  assert.equal(plain.includes("up next"), false);
  assert.equal(plain.includes("visit you shortly"), false);
  assert.equal(plain.includes("voucher"), false);
  assert.equal(plain.includes("review"), false);

  const full = leaveFinishSms({
    name: "Alysha McKinnon",
    business: "emoro",
    address,
    jobId,
    includeVoucher: true,
    reviewLink: "https://www.orosvc.com/rate/example",
    now,
  });
  assert.match(full, /we'd really appreciate a review:\nhttps:\/\/www\.orosvc\.com\/rate\/example/);
  assert.match(full, /\$60 voucher/);
  assert.match(full, /EMB-/);
  assert.equal(full.includes("up next"), false);

  const screen = readFileSync(new URL("../src/components/jobs/leave-screen.tsx", import.meta.url), "utf8");
  const finish = screen.indexOf("leaveFinishSms(");
  const departSms = screen.indexOf("topSms={departOffer.sms}");
  assert.ok(finish > 0);
  assert.ok(departSms > finish);
  assert.match(screen.slice(finish, departSms), /verbatim/);
  assert.match(screen.slice(0, finish), /outcome === "complete"/);
  assert.match(screen, /setDepartOffer\(null\)/);
  const route = readFileSync(new URL("../src/app/jobs/api/leave/open/route.ts", import.meta.url), "utf8");
  assert.match(route, /action === "review-link"/);
  assert.equal(route.includes("Departed At"), false);
});
