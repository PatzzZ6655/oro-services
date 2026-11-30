import type { IssueJob } from "@/lib/platform/invoices/issue";

/** Shown even when Notion is not connected. These are examples, not live jobs. */
export const exampleIssueJobs: IssueJob[] = [
  { id: "example-emoro", business: "emoro", title: "Example · 34 Darwin Rd, Boronia", customer: "Test Client", address: "34 Darwin Rd, Boronia", description: "Roof vent" },
  { id: "example-emporo", business: "emporo", title: "Example · 2 Test St, Box Hill", customer: "Test Client", address: "2 Test St, Box Hill", description: "Leaking tap" },
];
