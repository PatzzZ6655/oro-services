export function TemporaryBadge({ business, note }: { business?: string; note?: string }) {
  const emporo = business === "emporo";
  const chip = emporo
    ? "inline-flex items-center rounded-full border border-brand-blue bg-white px-2 py-0.5 text-xs font-semibold text-brand-blue"
    : "inline-flex items-center rounded-full border border-brand-orange bg-brand-orange-soft px-2 py-0.5 text-xs font-semibold text-brand-orange-ink";
  const detail = note?.trim() ?? "";
  return <span className={chip}>临时{detail ? ` ${detail}` : ""}</span>;
}
