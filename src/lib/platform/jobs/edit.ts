export type JobFields = {
  status: string;
  booked: string;
  description: string;
  tenantName: string;
  tenantPhone: string;
  tenantEmail: string;
  amount: string;
  keyCollectDate: string;
  keyCollectTime: string;
  keyReturnDate: string;
  keyReturnTime: string;
  waitingDate: string;
  waitingTime: string;
};

export type JobChange = {
  field: keyof JobFields;
  label: string;
  before: string;
  after: string;
};

const labels: Record<keyof JobFields, string> = {
  status: "Status",
  booked: "Booked time",
  description: "Description",
  tenantName: "Tenant name",
  tenantPhone: "Phone",
  tenantEmail: "Email",
  amount: "Amount ex GST",
  keyCollectDate: "Key collect date",
  keyCollectTime: "Key collect time",
  keyReturnDate: "Key return date",
  keyReturnTime: "Key return time",
  waitingDate: "Waiting follow-up date",
  waitingTime: "Waiting follow-up time",
};

export function hiddenName(value: string): boolean {
  return /^(unknown|unknow|vacant)\s*\*?$/i.test(value.trim());
}

export function hiddenPhone(value: string): boolean {
  const digits = value.replace(/\D/g, "");
  if (!digits) return false;
  let local = digits.startsWith("61") ? `0${digits.slice(2)}` : digits;
  if (!local.startsWith("0") && local.length === 9) local = `0${local}`;
  const subscriber = local.length >= 8 ? local.slice(-8) : local;
  return subscriber.length >= 6 && /^(\d)\1+$/.test(subscriber);
}

export function hiddenEmail(value: string): boolean {
  return value.trim().toLowerCase() === "unknown@gmail.com";
}

/** Side-panel values after a platform save. The date is the first ten characters of the booked time. */
export function savedPanelFields(fields: JobFields): { tenantPhone: string; scheduledStart: string; scheduledOn: string } {
  const booked = fields.booked.trim();
  const day = booked.slice(0, 10);
  return {
    tenantPhone: fields.tenantPhone,
    scheduledStart: booked,
    scheduledOn: /^\d{4}-\d{2}-\d{2}/.test(day) ? day : "",
  };
}

/** Placeholders are blank on the form. They are not deleted in Notion. */
export function shownFields(input: JobFields): JobFields {
  return {
    status: input.status.trim(),
    booked: input.booked.trim(),
    description: input.description.trim(),
    tenantName: hiddenName(input.tenantName) ? "" : input.tenantName.trim(),
    tenantPhone: hiddenPhone(input.tenantPhone) ? "" : input.tenantPhone.trim(),
    tenantEmail: hiddenEmail(input.tenantEmail) ? "" : input.tenantEmail.trim(),
    amount: input.amount.trim(),
    keyCollectDate: input.keyCollectDate.trim(),
    keyCollectTime: input.keyCollectTime.trim(),
    keyReturnDate: input.keyReturnDate.trim(),
    keyReturnTime: input.keyReturnTime.trim(),
    waitingDate: input.waitingDate.trim(),
    waitingTime: input.waitingTime.trim(),
  };
}

function shownBefore(field: keyof JobFields, raw: string): string {
  if (field === "tenantName" && hiddenName(raw)) return "Hidden placeholder";
  if (field === "tenantPhone" && hiddenPhone(raw)) return "Hidden placeholder";
  if (field === "tenantEmail" && hiddenEmail(raw)) return "Hidden placeholder";
  return raw.trim();
}

/** Fields Pat changed. A tenant change is on the Job only. */
export function jobChanges(raw: JobFields, next: JobFields): JobChange[] {
  const before = shownFields(raw);
  const after = shownFields(next);
  const fields = Object.keys(labels) as (keyof JobFields)[];
  return fields.flatMap((field) => {
    if (before[field] === after[field]) return [];
    return [{ field, label: labels[field], before: shownBefore(field, raw[field]), after: after[field] }];
  });
}

export function notionDiff(changes: readonly JobChange[]): string[] {
  return changes.map((change) => {
    const place = change.field.startsWith("tenant") ? " on the Job, not the Property" : "";
    const from = change.before || "blank";
    const to = change.after || "blank";
    return `${change.label}${place}: ${from} → ${to}`;
  });
}

/** The Notion compare is optional. Off means the platform record stands alone. */
export function parallelNotionDiff(changes: readonly JobChange[], enabled: boolean): string[] {
  return enabled ? notionDiff(changes) : [];
}
