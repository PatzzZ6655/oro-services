import { parseWorkbenchBusiness, sampleWorkbenchSnapshot } from "@/lib/platform/workbench/aggregator";

export function workbenchBootstrap(url: string) {
  const parsed = new URL(url);
  const business = parseWorkbenchBusiness(parsed.searchParams.get("business"));
  return sampleWorkbenchSnapshot(business);
}
