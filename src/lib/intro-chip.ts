/** Shown on the job checklist when the intro was skipped. It is not a sent tick. */
export const skippedIntroLabel = "已跳过介绍邮件";

export const wrongPhoneLabel = "错号";
export const wrongEmailLabel = "错邮箱";

/** A permanent bounce is not a sent tick. */
export function bouncedStepLabel(label = "Intro email"): string {
  return `退信 ${label}`;
}

/** Skipped chip text. A skip is not a sent message and not a booked time. */
export function skippedStepLabel(id: string): string {
  if (id === "sms") return "已跳过预约短信";
  if (id === "book") return "已跳过预约时间";
  if (id === "quote") return "已跳过报价";
  if (id === "depart") return "已跳过出发";
  if (id === "photos") return "已跳过拍照";
  return skippedIntroLabel;
}
