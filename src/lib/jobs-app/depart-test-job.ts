import { isSmsTestJob } from "@/lib/sms-job-statuses";
import { isTestJob } from "@/lib/platform/test-job";

/** The same positive TEST check the SMS-reply Depart guard uses. The guard-off "everyone passes" case is not included. */
export function isDepartStyleTestJob(input: { title?: string; address?: string; phones?: readonly string[] }): boolean {
  if (isSmsTestJob(input.title ?? "") || isSmsTestJob(input.address ?? "")) return true;
  return (input.phones ?? []).some((phone) => isTestJob(phone));
}
