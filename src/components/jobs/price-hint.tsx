"use client";

import { useEffect, useState } from "react";
import { postJobs } from "@/components/jobs/api";
import type { PriceHint } from "@/lib/jobs-app/price-index";
import type { Business } from "@/lib/jobs-app/types";

export function PriceHintLine({ business, text }: { business: Business; text: string }) {
  const [hint, setHint] = useState<PriceHint | null>(null);

  useEffect(() => {
    const next = text.trim();
    if (next.length < 3) {
      setHint(null);
      return;
    }
    let cancel = false;
    const timer = window.setTimeout(() => {
      postJobs<{ hint: PriceHint | null }>("/jobs/api/library", { mode: "price", business, text: next })
        .then((result) => { if (!cancel) setHint(result.hint); })
        .catch(() => { if (!cancel) setHint(null); });
    }, 250);
    return () => {
      cancel = true;
      window.clearTimeout(timer);
    };
  }, [business, text]);

  if (!hint) return null;
  return <p className="text-sm text-neutral-700">{hint.text}</p>;
}
