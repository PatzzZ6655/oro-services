import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { mergeFinishedJobs } from "../src/lib/platform/aftercare/run";
import { neonOwnsJob } from "../src/lib/platform/cutover/source";

test("a post-cutoff finished job stays on the own database status", () => {
  const copy = [{
    id: "new-job",
    business: "emoro" as const,
    address: "1 New St",
    status: "In Progress",
    scheduledDate: "",
    since: "2026-12-10",
    completedDate: "",
    hasInvoice: false,
    invoiceIssueDate: "",
    invoicePaid: false,
  }];
  const notion = [{ ...copy[0], status: "Mark as Job Finish", completedDate: "2026-12-11" }];
  const owned = neonOwnsJob("2026-12-10T01:00:00.000Z", { PLATFORM_NEON_PRIMARY: "1" });
  assert.equal(owned, true);
  const merged = owned ? copy : mergeFinishedJobs(copy, notion);
  assert.equal(merged[0]?.status, "In Progress");
});

test("an older finished job still takes the Notion status", () => {
  const copy = [{
    id: "old-job",
    business: "emoro" as const,
    address: "2 Old St",
    status: "In Progress",
    scheduledDate: "",
    since: "2026-12-01",
    completedDate: "",
    hasInvoice: false,
    invoiceIssueDate: "",
    invoicePaid: false,
  }];
  const notion = [{ ...copy[0], status: "Mark as Job Finish", completedDate: "2026-12-02" }];
  assert.equal(neonOwnsJob("2026-12-01T01:00:00.000Z", { PLATFORM_NEON_PRIMARY: "1" }), false);
  const merged = mergeFinishedJobs(copy, notion);
  assert.equal(merged[0]?.status, "Mark as Job Finish");
});

test("remaining Notion paths and the OpenClaw job list apply the cutoff", () => {
  const files = [
    "src/lib/platform/aftercare/run.ts",
    "src/lib/platform/intro/send.ts",
    "src/lib/platform/completion/run.ts",
    "src/lib/platform/invoices/doc-source.ts",
    "src/lib/platform/invoices/make-file.ts",
    "src/lib/sms-reply-jobs.ts",
    "src/app/jobs/api/schedule/route.ts",
    "src/app/internal/platform/jobs/status/route.ts",
    "src/lib/platform/calendar/notion.ts",
    "src/lib/jobs-app/visit-departed.ts",
    "src/lib/jobs-app/quote-doc.ts",
  ];
  for (const file of files) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.match(source, /neonOwnsJobId|chooseDeskJobs|neonPrimaryOn|writeOwnedJobPatch/, file);
  }
  const openClaw = readFileSync(new URL("../src/app/api/platform/cutoff-jobs/route.ts", import.meta.url), "utf8");
  assert.match(openClaw, /loadOpenClawJobs/);
  const loader = readFileSync(new URL("../src/lib/platform/cutover/openclaw-jobs.ts", import.meta.url), "utf8");
  for (const field of ["vacantCollectKeys", "google_calendar_event_id", "address_url", "job_tenants", "scheduled_end", "keys_returned", "agencyAddress", "time_zone", "office_address"]) {
    assert.match(loader, new RegExp(field));
  }
  const contacts = readFileSync(new URL("../src/lib/sms-reply-jobs.ts", import.meta.url), "utf8");
  assert.match(contacts, /platform\.job_tenants/);
  assert.match(contacts, /ownedJobsWhenNotionFails/);
  const vercel = readFileSync(new URL("../vercel.json", import.meta.url), "utf8");
  assert.equal(vercel.includes("notion-backup"), false);
  assert.equal(vercel.includes("cutoff-jobs"), false);
  const notes = readFileSync(new URL("../src/lib/jobs-app/job-notes-store.ts", import.meta.url), "utf8");
  assert.equal(notes.includes("CREATE TABLE IF NOT EXISTS platform.job_notes"), false);
  assert.match(notes, /platform\.job_edits/);
  assert.match(notes, /crypto\.randomUUID/);
  const visit = readFileSync(new URL("../src/lib/platform/cutover/owned-visit.ts", import.meta.url), "utf8");
  assert.match(visit, /platform\.leaves/);
  assert.match(visit, /platform\.departures/);
  assert.match(visit, /Left At/);
  const leave = readFileSync(new URL("../src/lib/platform/leave/run.ts", import.meta.url), "utf8");
  assert.match(leave, /readOwnedLeave/);
  const depart = readFileSync(new URL("../src/lib/platform/depart/run.ts", import.meta.url), "utf8");
  assert.match(depart, /writeOwnedVisitCreate/);
  const quotes = readFileSync(new URL("../src/lib/jobs-app/quote-doc.ts", import.meta.url), "utf8");
  assert.match(quotes, /crypto\.randomUUID/);
  const jobContacts = readFileSync(new URL("../src/lib/jobs-app/job-record.ts", import.meta.url), "utf8");
  assert.match(jobContacts, /dataSourceId: parent\.data_source_id/);
  const copy = readFileSync(new URL("../src/lib/platform/copy.ts", import.meta.url), "utf8");
  assert.equal(copy.includes("applyOfficeAddressSchema"), false);
  const vouchers = readFileSync(new URL("../src/lib/platform/vouchers/run.ts", import.meta.url), "utf8");
  assert.equal(vouchers.includes("CREATE TABLE"), false);
  const native = readFileSync(new URL("../src/lib/platform/native-job/create.ts", import.meta.url), "utf8");
  assert.equal(native.includes("api.notion.com"), false);
  assert.match(native, /crypto\.randomUUID/);
});
