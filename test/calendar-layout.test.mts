import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { applyCalendarBadge, calendarBadgeSupported, calendarHomeScreenApp, enableCalendarBadge, melbourneDayNumber } from "@/lib/jobs-app/calendar-badge";
import { calendarCompanyFill, calendarQueryMatch, calendarSources, durationLabel, holidayVisible, isoWeekNumber, melbourneGmtLabel } from "@/lib/jobs-app/calendar-layout";
import { chinaHolidaysCalendarId, victoriaHolidaysCalendarId } from "@/lib/platform/calendar/own-event";
import { companyCalendars } from "@/lib/platform/calendar/read";

test("week 52 covers 21 December 2026 and Melbourne is GMT+11 in summer", () => {
  assert.equal(isoWeekNumber("2026-12-21"), 52);
  assert.equal(melbourneGmtLabel("2026-12-21"), "GMT+11 Melbourne");
  assert.equal(melbourneGmtLabel("2026-06-21"), "GMT+10 Melbourne");
  assert.equal(durationLabel("05:00", "05:30"), "30min");
  assert.equal(durationLabel("09:00", "10:00"), "1h");
  assert.equal(calendarQueryMatch("para", "9 Para St, Balwyn"), true);
  assert.equal(calendarQueryMatch("missing", "9 Para St, Balwyn"), false);
  assert.equal(calendarCompanyFill.emoro, "#a67c2d");
  assert.equal(calendarCompanyFill.emporo, "#2563eb");
  assert.equal(calendarCompanyFill.personal, "#111111");
  assert.equal(calendarCompanyFill.reminder, "#111111");
  assert.deepEqual(calendarSources.map((source) => source.label), ["Emoro", "Emporo", "Vic Public Holiday", "China Public Holiday"]);
  assert.equal(calendarSources[0]?.fill, "#a67c2d");
  assert.equal(calendarSources[1]?.fill, "#2563eb");
  assert.equal(holidayVisible("vic", ["vicHoliday"]), false);
  assert.equal(holidayVisible("china", ["vicHoliday"]), true);
  assert.equal(companyCalendars.emoro.startsWith("c_b4565175"), true);
  assert.equal(companyCalendars.emporo.startsWith("c_07c83fe3"), true);
  assert.equal(victoriaHolidaysCalendarId.includes("import.calendar.google.com"), true);
  assert.equal(chinaHolidaysCalendarId, "en.china#holiday@group.v.calendar.google.com");
});

test("the phone calendar keeps the badge control in the bottom-left menu", () => {
  const screen = readFileSync(new URL("../src/components/jobs/calendar-screen.tsx", import.meta.url), "utf8");
  assert.match(screen, /aria-label="Calendar menu"/);
  assert.match(screen, /\{calendarBadgeLabel\}/);
  assert.match(screen, /Manage calendars/);
  assert.match(screen, /Vic Public Holiday|calendarSources/);
  assert.match(screen, /holidayVisible/);
  assert.match(screen, /Week \{isoWeekNumber/);
  assert.match(screen, /aria-label="New reminder"/);
  assert.match(screen, /choice-on bg-black text-white/);
  assert.equal(screen.includes("开启角标日期"), false);
  for (const feature of ["Unscheduled jobs", "touchDrag", "dropTrayAt", "Agenda", "Month", "Hours −", "Reload", "calendarHold", "Link job", "Open job", "Add a reminder", "All day", "min travel", "CalendarJobMenu", "confirmDraft", "deleteDraft", "DeskNav", "card.accent"]) {
    assert.match(screen, new RegExp(feature.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
});

test("home-screen detection and badge enable still set the Melbourne day", async () => {
  assert.equal(melbourneDayNumber(new Date("2026-12-20T14:00:00Z")), 21);
  assert.equal(calendarHomeScreenApp({ standalone: true }, { matchMedia: () => ({ matches: false }) }), true);
  assert.equal(calendarHomeScreenApp({}, { matchMedia: () => ({ matches: true }) }), true);
  assert.equal(calendarHomeScreenApp({}, { matchMedia: () => ({ matches: false }) }), false);
  assert.equal(calendarBadgeSupported(), false);
  assert.equal(await applyCalendarBadge(), false);
  assert.equal(await enableCalendarBadge(), false);
});
