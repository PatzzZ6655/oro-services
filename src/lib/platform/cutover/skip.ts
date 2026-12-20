import { isTestJob, testOnlyJobs } from "@/lib/platform/test-job";
import { ownDatabaseForCreatedAt } from "@/lib/platform/cutover/cutoff";

const lockedQuotes = /EMB_Q_0064|TEST_Q_S002/i;
const lockedInvoices = /(?:^|[^0-9])(?:EMB_INV_|EMP_INV_)?(?:0015|0069|0156)(?:[^0-9]|$)/i;

export type BackupSubject = {
  title?: string;
  address?: string;
  number?: string;
  phone?: string | readonly string[] | null;
  createdAt?: string;
};

/** Records the backup must never touch. */
export function backupSkipReason(subject: BackupSubject, env: object = process.env): string {
  const title = (subject.title ?? "").trim();
  const address = (subject.address ?? "").trim();
  const number = (subject.number ?? "").trim();
  const haystack = `${title} ${address} ${number}`;
  if (/^signature\s*-/i.test(title) || /^signature\s*-/i.test(number)) return "signature";
  if (/TEST LUM-80 depart B/i.test(haystack)) return "locked-test-visit";
  if (lockedQuotes.test(haystack)) return "locked-quote";
  if (/sharon white/i.test(haystack) || /12 burgundy dr/i.test(haystack)) return "locked-property";
  if (lockedInvoices.test(number) || lockedInvoices.test(title)) return "locked-invoice";
  if (testOnlyJobs(env)) {
    const recent = ownDatabaseForCreatedAt(subject.createdAt);
    const testTitle = /^test\b/i.test(title) || /^test\b/i.test(address);
    if (!recent && !testTitle && !isTestJob(subject.phone)) return "not-test-job";
  }
  return "";
}
