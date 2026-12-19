/** Shown on the job checklist when the intro was skipped. It is not a sent tick. */
export const skippedIntroLabel = "跳过 Intro email";

export const wrongPhoneLabel = "错号";
export const wrongEmailLabel = "错邮箱";

/** A permanent bounce is not a sent tick. */
export function bouncedStepLabel(label = "Intro email"): string {
  return `退信 ${label}`;
}

/** Skipped chip text. A skip is not a sent message and not a booked time. */
export function skippedStepLabel(id: string): string {
  if (id === "sms") return "跳过 First booking text";
  if (id === "book") return "跳过 Book a time";
  if (id === "quote") return "跳过 Quote";
  if (id === "depart") return "跳过 Depart";
  if (id === "photos") return "跳过 Photos";
  return skippedIntroLabel;
}
