/** Melbourne day of the month, 1–31. The home-screen badge cannot change while the app is closed. */
export function melbourneDayNumber(now = new Date()): number {
  return Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Melbourne", day: "numeric" }).format(now));
}

export function calendarBadgeSupported(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.setAppBadge === "function";
}

/** iPhone exposes Badging only to a Home Screen web app, not to a Safari tab. */
export function calendarHomeScreenApp(
  nav: { standalone?: boolean } | undefined = typeof navigator === "undefined" ? undefined : (navigator as Navigator & { standalone?: boolean }),
  media: { matchMedia?: (query: string) => { matches: boolean } } | undefined = typeof window === "undefined" ? undefined : window,
): boolean {
  if (nav?.standalone === true) return true;
  return media?.matchMedia?.("(display-mode: standalone)")?.matches === true;
}

export async function requestCalendarBadgePermission(): Promise<NotificationPermission | "unavailable"> {
  if (typeof Notification === "undefined" || typeof Notification.requestPermission !== "function") return "unavailable";
  if (Notification.permission === "granted" || Notification.permission === "denied") return Notification.permission;
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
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

/** Ask for notification permission when needed, then set today's Melbourne date on the icon. */
export async function enableCalendarBadge(now = new Date()): Promise<boolean> {
  await requestCalendarBadgePermission();
  return await applyCalendarBadge(now);
}
