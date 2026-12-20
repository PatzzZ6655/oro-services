import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { inflateSync } from "node:zlib";

import { melbourneDayNumber } from "@/lib/jobs-app/calendar-badge";
import { holidayMarks, ownReminderResource, ownReminderUrl, plusHour } from "@/lib/platform/calendar/own-event";
import { slotChoices, slotConfirmLine, slotSituation, slotStatusLine, slotWhen } from "@/lib/job-status/slot-ask";

test("a slot with no visit, a silent saved time, and a notified future visit offer different choices", () => {
  assert.equal(slotSituation([], false), "none");
  assert.deepEqual(slotChoices("none"), ["remind", "book"]);
  assert.equal(slotStatusLine("none", ""), "这单还没约过时间");
  assert.equal(slotSituation([{ date: "2026-12-15", time: "10:00" }], false), "silent");
  assert.equal(slotStatusLine("silent", slotWhen("2026-12-15", "10:00")), "这单已约 周二 15 Dec 10:00，之前的时间没发过通知");
  assert.equal(slotSituation([{ date: "2026-12-15", time: "10:00" }], true), "booked");
  assert.deepEqual(slotChoices("booked"), ["remind", "change", "add"]);
  assert.match(slotStatusLine("booked", "周二 15 Dec 10:00"), /已通知租客/);
  const first = slotConfirmLine({ choice: "book", situation: "none", address: "1 Test St", greeting: "Jean", tenantEmail: "jean@example.com", pmEmail: "pm@example.com", business: "emoro", date: "2026-12-15", time: "10:00" });
  assert.match(first, /jean@example.com/);
  assert.match(first, /pm@example.com/);
  const updated = slotConfirmLine({ choice: "change", situation: "booked", address: "1 Test St", greeting: "Jean", tenantEmail: "jean@example.com", pmEmail: "pm@example.com", business: "emoro", date: "2026-12-16", time: "11:00" });
  assert.match(updated, /将只发给 jean@example.com/);
  assert.equal(updated.includes("pm@example.com"), false);
  assert.match(slotConfirmLine({ choice: "remind", situation: "none", address: "", greeting: "", tenantEmail: "", pmEmail: "", business: "emoro", date: "2026-12-15", time: "10:00" }), /不会通知任何人/);
});

test("a reminder has no guests, does not notify, and a holiday is only a day label", () => {
  assert.equal(plusHour("09:00"), "10:00");
  const body = ownReminderResource({ title: "Call back", date: "2026-12-14", start: "09:00", end: "10:00", note: "Keys", calendar: "reminders", jobId: "job-1", business: "emoro", address: "Unit 3/936 Station St" });
  assert.ok(body);
  assert.equal("attendees" in body, false);
  assert.deepEqual(body.reminders, { useDefault: false });
  assert.match(String(body.description), /https:\/\/www\.orosvc\.com\/jobs\/job\/job-1\?business=emoro/);
  assert.match(ownReminderUrl("cal-id", "event-1"), /sendUpdates=none$/);
  const marks = holidayMarks([
    { summary: "Christmas Day", status: "confirmed", startDate: "2026-12-25", endDate: "2026-12-26" },
    { summary: "Tentative Day", status: "tentative", startDate: "2026-12-26", endDate: "2026-12-27" },
    { summary: "Cancelled Day", status: "cancelled", startDate: "2026-12-27", endDate: "2026-12-28" },
  ]);
  assert.deepEqual(marks, [{ day: "2026-12-25", name: "Christmas Day", source: "vic" }, { day: "2026-12-26", name: "Tentative Day", source: "vic" }]);
  assert.deepEqual(holidayMarks([{ summary: "National Day", status: "confirmed", startDate: "2026-10-01", endDate: "2026-10-02" }], "china"), [{ day: "2026-10-01", name: "National Day", source: "china" }]);
  assert.equal(melbourneDayNumber(new Date("2026-12-13T14:00:00Z")), 14);
  const route = readFileSync(new URL("../src/app/jobs/api/calendar/route.ts", import.meta.url), "utf8");
  const screen = readFileSync(new URL("../src/components/jobs/calendar-screen.tsx", import.meta.url), "utf8");
  const page = readFileSync(new URL("../src/app/jobs/calendar/page.tsx", import.meta.url), "utf8");
  const manifest = readFileSync(new URL("../public/jobs/calendar/manifest.webmanifest", import.meta.url), "utf8");
  const jobsManifest = readFileSync(new URL("../public/jobs/manifest.webmanifest", import.meta.url), "utf8");
  assert.equal(route.includes("applyBooking"), false);
  assert.match(route, /mode !== "reminder"/);
  assert.equal(screen.includes("Saving the visit"), false);
  assert.match(screen, /openSlot/);
  assert.match(screen, /applyCalendarBadge/);
  const trayAt = screen.indexOf('aria-label="Unscheduled jobs"');
  const gridAt = screen.indexOf("ref={grid}");
  const menuAt = screen.indexOf('aria-label="Calendar menu"');
  const badgeAt = screen.indexOf("{calendarBadgeLabel}");
  assert.ok(trayAt >= 0 && gridAt > trayAt && menuAt > gridAt && badgeAt > menuAt);
  assert.match(screen, /enableCalendarBadge/);
  assert.match(screen, /if \(calendarBadgeSupported\(\)\) void applyCalendarBadge\(\)/);
  assert.equal(screen.includes('Notification.permission === "granted"'), false);
  assert.match(readFileSync(new URL("../src/lib/jobs-app/calendar-badge.ts", import.meta.url), "utf8"), /await applyCalendarBadge\(now\)/);
  assert.match(screen, /aria-label="Refresh"/);
  assert.match(screen, /overscrollBehaviorY = "none"/);
  assert.match(screen, /overscroll-y-auto/);
  assert.match(screen, /h-dvh/);
  assert.match(screen, /max-h-\[70vh\]/);
  assert.equal(screen.includes("max-h-[52vh]"), false);
  assert.equal(readFileSync(new URL("../src/app/jobs/layout.tsx", import.meta.url), "utf8").includes("overscroll"), false);
  assert.match(page, /\/jobs\/calendar\/manifest\.webmanifest/);
  assert.match(manifest, /"start_url": "\/jobs\/calendar"/);
  assert.match(manifest, /"name": "ORO Calendar"/);
  assert.match(manifest, /"short_name": "Calendar"/);
  assert.match(manifest, /"display": "standalone"/);
  assert.match(jobsManifest, /"start_url": "\/jobs"/);
  assert.match(jobsManifest, /"name": "ORO Jobs"/);
});

function calendarPng(file: string): { png: Buffer; width: number; raw: Buffer } {
  const png = readFileSync(new URL(file, import.meta.url));
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(png[24], 8);
  assert.equal(png[25], 2);
  assert.equal(png.includes(Buffer.from("tRNS")), false);
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  let off = 8;
  const parts: Buffer[] = [];
  while (off < png.length) {
    const len = png.readUInt32BE(off);
    const type = png.subarray(off + 4, off + 8).toString();
    if (type === "IDAT") parts.push(png.subarray(off + 8, off + 8 + len));
    off += 12 + len;
  }
  const inflated = inflateSync(Buffer.concat(parts));
  const raw = Buffer.alloc(width * height * 3);
  let src = 0;
  for (let y = 0; y < height; y++) {
    assert.equal(inflated[src], 0);
    inflated.copy(raw, y * width * 3, src + 1, src + 1 + width * 3);
    src += 1 + width * 3;
  }
  return { png, width, raw };
}

test("the ORO Calendar icon is a white page with a red band and a quiet grid", () => {
  for (const [file, size] of [
    ["../public/jobs/calendar/apple-touch-icon.png", 180],
    ["../public/jobs/calendar/icon-192.png", 192],
    ["../public/jobs/calendar/icon-512.png", 512],
  ] as const) {
    const { png, width, raw } = calendarPng(file);
    assert.equal(width, size);
    assert.equal(png.readUInt32BE(20), size);
    const top = (Math.round(size * 0.04) * size + Math.round(size / 2)) * 3;
    assert.ok(raw[top]! > 220 && raw[top + 1]! < 90 && raw[top + 2]! < 80);
    const faint = (r: number, g: number, b: number) => Math.abs(r - g) < 8 && Math.abs(g - b) < 8 && r >= 228 && r <= 244;
    let grey = 0;
    let white = 0;
    let nearEdge = 0;
    for (let y = Math.round(size * 0.32); y < Math.round(size * 0.94); y++) {
      for (let x = Math.round(size * 0.06); x < Math.round(size * 0.94); x++) {
        const i = (y * size + x) * 3;
        const r = raw[i]!;
        const g = raw[i + 1]!;
        const b = raw[i + 2]!;
        if (r > 250 && g > 250 && b > 250) white += 1;
        else if (faint(r, g, b)) {
          grey += 1;
          if (x < size * 0.16 || x > size * 0.84 || y > size * 0.86) nearEdge += 1;
        }
      }
    }
    assert.ok(white > 40);
    assert.ok(grey > 12);
    assert.ok(nearEdge > 4);
  }
  const jobs = readFileSync(new URL("../public/jobs/icons/icon-512-jobs.png", import.meta.url));
  assert.notEqual(jobs.equals(readFileSync(new URL("../public/jobs/calendar/icon-512.png", import.meta.url))), true);
});
