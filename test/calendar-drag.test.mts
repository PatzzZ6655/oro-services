import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { calendarChipPhase, calendarDragArmMs, calendarDropDay, calendarDropStart } from "@/lib/jobs-app/calendar-drag";
import { calendarHoldMs } from "@/lib/jobs-app/calendar-menu";

test("a short hold arms a chip drag, an early swipe still scrolls, and a still hold opens the menu", () => {
  assert.equal(calendarDragArmMs < calendarHoldMs, true);
  assert.equal(calendarChipPhase({ elapsedMs: 80, dx: 0, dy: 0, armed: false, dragging: false }), "pending");
  assert.equal(calendarChipPhase({ elapsedMs: 80, dx: 24, dy: 2, armed: false, dragging: false }), "scroll");
  assert.equal(calendarChipPhase({ elapsedMs: calendarDragArmMs, dx: 1, dy: 1, armed: false, dragging: false }), "armed");
  assert.equal(calendarChipPhase({ elapsedMs: calendarDragArmMs + 40, dx: 0, dy: 18, armed: true, dragging: false }), "dragging");
  assert.equal(calendarChipPhase({ elapsedMs: calendarHoldMs, dx: 0, dy: 0, armed: true, dragging: false }), "menu");
  assert.equal(calendarChipPhase({ elapsedMs: 900, dx: 4, dy: 30, armed: true, dragging: true }), "dragging");
});

test("dropping on a timed day uses the hour under the finger and other views stay at 09:00", () => {
  assert.equal(calendarDropStart(120, 0, 240, true), "12:00");
  assert.equal(calendarDropStart(-10, 0, 240, true), "00:00");
  assert.equal(calendarDropStart(400, 0, 240, true), "23:00");
  assert.equal(calendarDropStart(120, 0, 240, false), "09:00");
  assert.deepEqual(calendarDropDay("2026-12-21", "1"), { day: "2026-12-21", timed: true });
  assert.deepEqual(calendarDropDay("2026-12-21", "0"), { day: "2026-12-21", timed: false });
  assert.equal(calendarDropDay("Monday", "1"), null);
});

test("unscheduled chips keep desktop drag and add a phone touch drop onto calendar days", () => {
  const calendar = readFileSync(new URL("../src/components/jobs/calendar-screen.tsx", import.meta.url), "utf8");
  const menu = readFileSync(new URL("../src/components/jobs/calendar-job-menu.tsx", import.meta.url), "utf8");
  assert.match(calendar, /draggable/);
  assert.match(calendar, /touchDrag/);
  assert.match(calendar, /onTouchDrop/);
  assert.match(calendar, /dropTrayAt/);
  assert.match(calendar, /data-drop-day=\{day\}/);
  assert.match(calendar, /data-drop-timed="1"/);
  assert.match(calendar, /openSlot\(day, start, job\)/);
  assert.match(calendar, /touch-pan-x/);
  assert.match(calendar, /aria-label="Unscheduled jobs"/);
  assert.match(calendar, /min-\[1100px\]:flex-wrap/);
  assert.match(calendar, /min-\[1100px\]:overflow-x-visible/);
  assert.match(menu, /calendarDragArmMs/);
  assert.match(menu, /setPointerCapture/);
  assert.match(menu, /touch-pan-x/);
  assert.match(menu, /onTouchDrop/);
});
