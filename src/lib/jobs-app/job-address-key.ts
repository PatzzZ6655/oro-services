import type { Business } from "@/lib/jobs-app/types";

export function jobAddressKey(business: Business): string {
  return business === "emoro" ? "Property Address (rollup)" : "Address Rollup";
}
