/** Melbourne day of the month, 1–31. The home-screen badge cannot change while the app is closed. */
export function melbourneDayNumber(now = new Date()): number {
  return Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne", day: "numeric" }).format(now));
}

export function calendarBadgeSupported(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.setAppBadge === "function";
}

/** Sets the installed icon badge. It does not register for push and does not notify anyone. */
export async function applyCalendarBadge(now = new Date()): Promise<boolean> {
  if (!calendarBadgeSupported()) return false;
  try {
    await navigator.setAppBadge(melbourneDayNumber(now));
    return true;
  } catch {
    return false;
  }
}
