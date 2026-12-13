import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { actionHint } from "@/lib/job-action-hints";
import { keptThreadId, melbourneLongDay, nativeKeyEmailEnabled, nativeNeighbourEmailEnabled, planKeyPickupLetter, planNeighbourLetter } from "@/lib/platform/job-mail/letters";

test("the key pickup letter matches the old email and stays on the test inbox", () => {
  assert.equal(melbourneLongDay("2026-12-01"), "Tuesday 1 December");
  assert.equal(nativeKeyEmailEnabled({}), false);
  assert.equal(nativeKeyEmailEnabled({ PLATFORM_NATIVE_KEY_EMAIL: "1" }), true);
  const real = planKeyPickupLetter({
    business: "emoro",
    address: "2/57 Summit Dr, Bulleen",
    pmFirst: "Sarah Jones",
    pmEmail: "Sarah@Agency.com",
    pickupDate: "2026-12-01",
    alreadySent: false,
    force: false,
    testJob: false,
  });
  assert.equal(real.send, true);
  assert.equal(real.to, "sarah@agency.com");
  assert.equal(real.bcc, "info.emoro@orosvc.com");
  assert.equal(real.alias, "info.emoro@orosvc.com");
  assert.equal(real.fromName, "Emoro Building");
  assert.equal(real.subject, "Key pickup – 2/57 Summit Dr, Bulleen – Emoro Building");
  assert.equal(real.html, "Hi Sarah,<br><br>We've been asked to attend <b>2/57 Summit Dr, Bulleen</b>, which we understand is vacant, so we'll need to collect the keys from your office.<br><br>We're planning to pick them up on <b>Tuesday 1 December</b>. Would you mind having the keys ready for us? Much appreciated.<br><br>We'll return the keys to your office as soon as the works are finished.<br><br>Kind regards,<br>Emoro Building");
  const testJob = planKeyPickupLetter({ ...real, pmEmail: "Sarah@Agency.com", address: real.subject, pmFirst: "Sarah", pickupDate: "2026-12-01", business: "emporo", alreadySent: true, force: false, testJob: true });
  assert.equal(testJob.send, false);
  assert.equal(testJob.reason, "already");
  const forced = planKeyPickupLetter({
    business: "emporo",
    address: "TEST 97 Invoice Test St",
    pmFirst: "Pat",
    pmEmail: "pm@agency.com",
    pickupDate: "soon",
    alreadySent: true,
    force: true,
    testJob: true,
  });
  assert.equal(forced.to, "zhuyubskl@gmail.com");
  assert.equal(forced.bcc, "");
  assert.equal(forced.subject.startsWith("[TEST] Key pickup – "), true);
  assert.equal(forced.alias, "info.emporo@orosvc.com");
  assert.equal(planKeyPickupLetter({ ...forced, pmEmail: "", alreadySent: false, force: false, testJob: false, address: "1 Test St", pmFirst: "Pat", pickupDate: "2026-12-01", business: "emoro" }).reason, "no-email");
});

test("the neighbour letter keeps a followed-up status and reuses the thread id", () => {
  assert.equal(nativeNeighbourEmailEnabled({}), false);
  const letter = planNeighbourLetter({
    business: "emoro",
    address: "A & B <lane>",
    summary: "roof work",
    date: "2026-12-01",
    impactLine: "Water off",
    toName: "Ann Lee",
    toEmail: "Ann@Neighbour.com",
    contacted: "Followed up",
    testJob: false,
  });
  assert.equal(letter.to, "ann@neighbour.com");
  assert.equal(letter.bcc, "info.emoro@orosvc.com");
  assert.equal(letter.contacted, "Followed up");
  assert.equal(letter.subject, "Upcoming works near your property – A & B <lane> – Emoro Building");
  assert.equal(letter.html, "Hi Ann,<br><br>I&#39;m Pat from Emoro Building. We&#39;re doing some roof work at <b>A &amp; B &lt;lane></b>, planned for <b>Tuesday 1 December</b>. Water off Is there a time that suits, or anything we should know?<br><br>Reply here or call or text me on 0430 016 655.<br><br>Kind regards,<br>Emoro Building");
  assert.match(letter.html, /0430 016 655/);
  const fresh = planNeighbourLetter({ ...letter, toName: "Ann", toEmail: "ann@neighbour.com", contacted: "none", impactLine: "", summary: "roof work", date: "2026-12-01", address: "1 Test St", business: "emoro", testJob: true });
  assert.equal(fresh.contacted, "N1 sent");
  assert.equal(fresh.to, "zhuyubskl@gmail.com");
  assert.equal(fresh.bcc, "");
  assert.equal(fresh.subject.startsWith("[TEST] "), true);
  const dated = planNeighbourLetter({
    business: "emoro",
    address: "TEST 97 Invoice Test St, Mitcham",
    summary: "roof work",
    date: "2026-12-01",
    impactLine: "",
    toName: "Ann",
    toEmail: "ann@neighbour.com",
    contacted: "none",
    testJob: true,
  });
  const undated = planNeighbourLetter({ ...dated, date: "", toName: "Ann", toEmail: "ann@neighbour.com", impactLine: "", summary: "roof work", address: "TEST 97 Invoice Test St, Mitcham", business: "emoro", contacted: "none", testJob: true });
  assert.match(dated.html, /at <b>TEST 97 Invoice Test St, Mitcham<\/b>, planned for <b>Tuesday 1 December<\/b>\. Is there a time/);
  assert.match(undated.html, /at <b>TEST 97 Invoice Test St, Mitcham<\/b>\. Is there a time/);
  assert.equal(undated.html.includes("planned for"), false);
  assert.equal(keptThreadId("thread-1", "new-id"), "thread-1");
  assert.equal(keptThreadId("", "new-id"), "new-id");
  const hint = actionHint("neighbourEmail");
  assert.equal(hint.length > 0 && hint.length <= 40, true);
  assert.equal(/make|notion/i.test(hint), false);
  const route = readFileSync(new URL("../src/app/jobs/api/job/route.ts", import.meta.url), "utf8");
  assert.equal(route.includes("sendKeyPickup"), false);
  assert.equal(route.includes("sendNeighbourEmail"), false);
  assert.match(route, /nativeKeyEmailEnabled/);
  assert.match(route, /confirm !== true/);
  const phone = readFileSync(new URL("../src/components/jobs/group-sms-screen.tsx", import.meta.url), "utf8");
  assert.equal(phone.includes("groupEmail"), false);
});
