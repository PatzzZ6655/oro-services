import "server-only";

import pg from "pg";
import { publicRuntimeCheck } from "@/lib/jobs/public-schema-ready";
import { databaseConnectionString, publicRuntimeDatabaseUrl } from "@/lib/jobs/connection";
import {
  getJob,
  insertJob,
  insertJobReport,
  latestAnswers,
  listJobReports,
  searchJobs,
  setJobStatus,
  type JobRow,
  type Query,
  type ReportRow,
} from "@/lib/jobs/queries";

let pool: pg.Pool | null = null;
const ensureSchema = publicRuntimeCheck("jobs");

export function databaseConfigured(): boolean {
  return Boolean(publicRuntimeDatabaseUrl("staff"));
}

function requireScopedUrl(): string {
  const url = publicRuntimeDatabaseUrl("staff");
  if (!url) throw new Error("Public database connection is unavailable.");
  return url;
}

function getPool(): pg.Pool {
  if (!pool) {
    pool = new pg.Pool({ connectionString: databaseConnectionString(requireScopedUrl()), max: 1 });
  }
  return pool;
}

const query: Query = async <T>(text: string, params: unknown[] = []) => {
  const result = await getPool().query(text, params);
  return result.rows as T[];
};

async function withDb<T>(run: () => Promise<T>): Promise<T> {
  if (!databaseConfigured()) throw new Error("Jobs database not connected");
  await ensureSchema(query);
  return run();
}

export async function createJob(input: {
  company: "emoro" | "emporo";
  clientName: string;
  phone: string;
  email: string;
  address: string;
  createdBy: string;
}): Promise<JobRow> {
  return withDb(() => insertJob(query, { ...input, id: crypto.randomUUID() }));
}

export async function findJobs(term: string): Promise<JobRow[]> {
  return withDb(() => searchJobs(query, term));
}

export async function readJob(id: string): Promise<JobRow | null> {
  return withDb(() => getJob(query, id));
}

export async function markJob(id: string, status: "open" | "complete"): Promise<void> {
  await withDb(() => setJobStatus(query, id, status));
}

export async function readJobReports(jobId: string): Promise<ReportRow[]> {
  return withDb(() => listJobReports(query, jobId));
}

export async function recordJobReport(input: {
  jobId: string;
  formType: string;
  driveFileId: string;
  driveUrl: string;
  answers: string;
  submittedBy: string;
}): Promise<void> {
  await withDb(() => insertJobReport(query, { ...input, id: crypto.randomUUID() }));
}

export async function copyLast(jobId: string, formType: string, address: string): Promise<Record<string, string> | null> {
  return withDb(() => latestAnswers(query, jobId, formType, address));
}
