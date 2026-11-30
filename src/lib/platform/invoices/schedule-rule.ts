export type NoticeRecipient = {
  id: string;
  role: "tenant" | "customer" | "pm";
  bookedIntro: boolean;
  ccPm: boolean;
};

/**
 * Design only. Not used by the live schedule action.
 * The first Schedule Created email is skipped for a tenant or customer who already
 * received the time in an Already booked intro. The PM is skipped only when that
 * intro also had CC PM ticked. Schedule Updated still goes to everyone.
 */
export function scheduleNoticeRecipients(notice: "created" | "updated", recipients: readonly NoticeRecipient[]): NoticeRecipient[] {
  if (notice === "updated") return [...recipients];
  return recipients.filter((person) => {
    if (!person.bookedIntro) return true;
    if (person.role === "pm") return !person.ccPm;
    return false;
  });
}
