import {runtimeSchemaVerified} from "@/lib/platform/parallel/schema-ready";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { closedJobStatuses, type AccessChoice, type JobTypeChoice } from "@/lib/jobs-app/new-job-setup";
import { stageLine } from "@/lib/job-status/stage";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import { testBranchId } from "@/lib/platform/automations/types";
import { openBillingQuery } from "@/lib/platform/billing/quote-store";
import type { Business } from "@/lib/jobs-app/types";

export type LinkedJob = { jobId: string; title: string; address: string; status: string; stage: string };

export type JobFamily = {
  parent: LinkedJob | null;
  children: LinkedJob[];
  jobType: string;
  access: string;
  neighbour: boolean;
};

const emptyFamily = (): JobFamily => ({ parent: null, children: [], jobType: "", access: "", neighbour: false });

function compact(id: string): string {
  return id.replace(/-/g, "");
}

async function ensure(query: Query): Promise<void> {
  if(await runtimeSchemaVerified(query,"jobLink"))return;
  const source = readFileSync(join(process.cwd(), "db/migrations/040_parent_job.sql"), "utf8");
  for (const statement of sqlStatements(source)) {
    if (statement.trim()) await query(statement);
  }
}

async function openedQuery(): Promise<Query | null> {
  const opened = await openBillingQuery();
  if (!opened || opened.branch !== testBranchId) return null;
  await ensure(opened.query);
  return opened.query;
}

export async function saveJobLink(input: {
  jobId: string;
  parentJobId: string;
  jobType: JobTypeChoice | "";
  access: AccessChoice;
  neighbour: boolean;
}): Promise<void> {
  const query = await openedQuery();
  if (!query) return;
  await query(
    `UPDATE platform.jobs
     SET parent_job_id = NULLIF($2, ''),
         job_type = NULLIF($3, ''),
         access_mode = NULLIF($4, ''),
         neighbour_involved = $5
     WHERE replace(notion_id, '-', '') = replace($1, '-', '')`,
    [input.jobId, compact(input.parentJobId), input.jobType, input.access, input.neighbour],
  );
}

type Row = { notion_id: string; title: string | null; address: string | null; status: string | null; job_type: string | null; access_mode: string | null; neighbour_involved: boolean | null; parent_job_id: string | null };

function linked(row: Row): LinkedJob {
  const status = row.status ?? "";
  return { jobId: row.notion_id, title: row.title ?? "", address: row.address ?? "", status, stage: stageLine(status) };
}

export async function loadJobFamily(jobId: string): Promise<JobFamily> {
  try {
    const query = await openedQuery();
    if (!query) return emptyFamily();
    const id = compact(jobId);
    const self = await query<Row>(
      `SELECT notion_id, title, address, status, job_type, access_mode, neighbour_involved, parent_job_id
       FROM platform.jobs WHERE replace(notion_id, '-', '') = $1 LIMIT 1`,
      [id],
    );
    const row = self[0];
    if (!row) return emptyFamily();
    const children = await query<Row>(
      `SELECT notion_id, title, address, status, job_type, access_mode, neighbour_involved, parent_job_id
       FROM platform.jobs WHERE replace(coalesce(parent_job_id, ''), '-', '') = $1 ORDER BY title`,
      [id],
    );
    let parent: LinkedJob | null = null;
    const parentId = compact(row.parent_job_id ?? "");
    if (parentId) {
      const found = await query<Row>(
        `SELECT notion_id, title, address, status, job_type, access_mode, neighbour_involved, parent_job_id
         FROM platform.jobs WHERE replace(notion_id, '-', '') = $1 LIMIT 1`,
        [parentId],
      );
      parent = found[0] ? linked(found[0]) : { jobId: parentId, title: "", address: "", status: "", stage: "" };
    }
    return {
      parent,
      children: children.map(linked),
      jobType: row.job_type ?? "",
      access: row.access_mode ?? "",
      neighbour: row.neighbour_involved === true,
    };
  } catch {
    return emptyFamily();
  }
}

export async function searchParentJobs(input: { business: Business; address: string; query: string }): Promise<LinkedJob[]> {
  try {
    const query = await openedQuery();
    if (!query) return [];
    const needle = input.query.replace(/[%_]/g, "").trim();
    const rows = await query<Row>(
      `SELECT notion_id, title, address, status, job_type, access_mode, neighbour_involved, parent_job_id
       FROM platform.jobs
       WHERE business = $1
         AND coalesce(status, '') <> ALL($2::text[])
         AND ($3 = '' OR coalesce(title, '') ILIKE '%' || $3 || '%' OR coalesce(address, '') ILIKE '%' || $3 || '%' OR notion_id ILIKE '%' || $3 || '%')
       ORDER BY CASE
         WHEN lower(coalesce(address, '')) = lower($4) THEN 0
         WHEN $4 <> '' AND lower(coalesce(address, '')) LIKE '%' || lower($4) || '%' THEN 1
         ELSE 2 END, title
       LIMIT 20`,
      [input.business, [...closedJobStatuses], needle, input.address.trim()],
    );
    return rows.map(linked);
  } catch {
    return [];
  }
}
