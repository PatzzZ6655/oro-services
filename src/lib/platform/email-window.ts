/** Timed platform emails. 07:30 inclusive, 17:30 exclusive, Australia/Melbourne, including weekends. */
export const emailWindowOpenMinutes = 7 * 60 + 30;
export const emailWindowCloseMinutes = 17 * 60 + 30;

function melbourneParts(now: Date): (type: string) => string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Australia/Melbourne",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZoneName: "longOffset",
  }).formatToParts(now);
  return (type: string) => parts.find((part) => part.type === type)?.value ?? "";
}

/** True from 07:30 through 17:29. 07:29 and 17:30 wait until the next 07:30. */
export function emailSendWindow(now = new Date()): boolean {
  const pick = melbourneParts(now);
  const minutes = Number(pick("hour")) * 60 + Number(pick("minute"));
  return minutes >= emailWindowOpenMinutes && minutes < emailWindowCloseMinutes;
}

/** Today's 07:30 in Melbourne. A queued item from before this instant is ready at the opening. */
export function melbourneEmailOpen(now = new Date()): Date {
  const pick = melbourneParts(now);
  const offset = pick("timeZoneName").replace("GMT", "") || "+00:00";
  return new Date(`${pick("year")}-${pick("month")}-${pick("day")}T07:30:00${offset}`);
}
