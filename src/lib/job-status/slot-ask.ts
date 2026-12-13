import { bookingMail, type BookingAction } from "@/lib/job-status/booking-plan";

export type SlotSituation = "none" | "silent" | "booked";

export type SlotChoice = "remind" | "book" | "change" | "add";

export type SlotVisit = { date: string; time: string };

const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A saved visit that was never emailed does not count as a first notice. */
export function slotSituation(visits: readonly SlotVisit[], notified: boolean): SlotSituation {
  if (visits.length === 0) return "none";
  if (!notified) return "silent";
  return "booked";
}

export function nextSlotVisit(visits: readonly SlotVisit[], today: string): SlotVisit | null {
  const dated = visits.filter((visit) => /^\d{4}-\d{2}-\d{2}$/.test(visit.date));
  const future = dated.filter((visit) => visit.date >= today).sort((left, right) => `${left.date}T${left.time}`.localeCompare(`${right.date}T${right.time}`));
  if (future[0]) return future[0];
  const past = [...dated].sort((left, right) => `${right.date}T${right.time}`.localeCompare(`${left.date}T${left.time}`));
  return past[0] ?? null;
}

export function slotWhen(date: string, time: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (!match) return "";
  const utc = new Date(`${match[1]}-${match[2]}-${match[3]}T00:00:00Z`);
  const weekday = weekdays[utc.getUTCDay()] ?? "";
  const month = months[Number(match[2]) - 1] ?? "";
  const clock = /^\d{2}:\d{2}$/.test(time.trim()) ? ` ${time.trim()}` : "";
  return `${weekday} ${Number(match[3])} ${month}${clock}`;
}

export function slotStatusLine(situation: SlotSituation, when: string): string {
  if (situation === "none") return "这单还没约过时间";
  if (situation === "silent") return `这单已约 ${when}，之前的时间没发过通知`;
  return `这单已约 ${when}，已通知租客`;
}

export function slotChoices(situation: SlotSituation): SlotChoice[] {
  if (situation === "booked") return ["remind", "change", "add"];
  return ["remind", "book"];
}

export function slotChoiceLabel(choice: SlotChoice, situation: SlotSituation, when: string): string {
  if (choice === "remind") return "只当提醒，不通知";
  if (choice === "book") return situation === "silent" ? "约这个时间并通知（之前的时间没发过通知）" : "约这个时间并通知租客";
  if (choice === "change") return `改到这个时间（原来的 ${when} 作废）并通知`;
  return "另加一次上门并通知";
}

export function slotChoiceHint(choice: SlotChoice, situation: SlotSituation): "slotRemind" | "slotBook" | "slotBookSilent" | "slotChange" | "slotAdd" {
  if (choice === "remind") return "slotRemind";
  if (choice === "change") return "slotChange";
  if (choice === "add") return "slotAdd";
  return situation === "silent" ? "slotBookSilent" : "slotBook";
}

export function slotBookingAction(choice: SlotChoice): BookingAction | "" {
  if (choice === "book") return "book";
  if (choice === "change") return "change";
  if (choice === "add") return "add";
  return "";
}

/** Who the existing schedule mail would tell. Reminder only tells nobody. */
export function slotConfirmLine(input: {
  choice: SlotChoice;
  situation: SlotSituation;
  address: string;
  greeting: string;
  tenantEmail: string;
  pmEmail: string;
  business: "emoro" | "emporo";
  date: string;
  time: string;
}): string {
  if (input.choice === "remind") return "只保存到日历，不会通知任何人。";
  const action = slotBookingAction(input.choice);
  if (!action) return "不会发邮件。";
  const introduced = input.situation === "booked";
  const mail = bookingMail({
    action,
    introduced,
    notify: true,
    slot: { date: input.date, time: input.time },
    address: input.address,
    greeting: input.greeting,
    tenantEmail: input.tenantEmail,
    pmEmail: input.pmEmail,
    business: input.business,
    brand: input.business === "emporo" ? "Emporo Plumbing" : "Emoro Building",
    before: [],
    next: [],
  });
  if (!mail?.send) return "不会发邮件。";
  if (mail.cc.trim()) return `将发给 ${mail.to}，并抄送 ${mail.cc}。`;
  return `将只发给 ${mail.to}。`;
}
