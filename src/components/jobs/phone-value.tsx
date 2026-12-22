"use client";

import { formatPhone, phoneTelHref } from "@/lib/jobs-app/phones";
import { wrongPhoneLabel } from "@/lib/intro-chip";
import { hiddenPhone } from "@/lib/platform/jobs/edit";

export function PhoneValue({
  value,
  muted,
  badge,
  className = "underline",
  onCall,
}: {
  value: string;
  muted?: boolean;
  badge?: string;
  className?: string;
  onCall?: () => void;
}) {
  if (!value.trim()) return null;
  const display = formatPhone(value);
  const href = phoneTelHref(value, muted);
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {href ? (
        <a href={href} className={className} onClick={onCall}>{display}</a>
      ) : (
        <span className={muted ? "line-through text-neutral-500" : ""}>{display}</span>
      )}
      {muted && badge ? <span className="rounded border border-black px-1 text-xs font-semibold">{badge}</span> : null}
    </span>
  );
}

export function TenantPhoneValue({ phone, muted }: { phone: string; muted?: boolean }) {
  if (!phone.trim() || hiddenPhone(phone)) return "—";
  return <PhoneValue value={phone} muted={muted} badge={wrongPhoneLabel} />;
}
