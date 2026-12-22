import type { Query } from "@/lib/jobs/queries";
import { sameAddressTemporarySuggestions, type TemporarySuggestion } from "@/lib/jobs-app/temporary-contact";

type CurrentJob = { property_id: string | null; address: string | null };
type HistoryRow = {
  job_id: string;
  property_id: string | null;
  address: string | null;
  name: string | null;
  phone: string | null;
  email: string | null;
  note: string | null;
};

/** Previous temporary contacts at the same property or normalised address. Never attached by this read. */
export async function loadTemporarySuggestions(query: Query, jobId: string): Promise<TemporarySuggestion[]> {
  try {
    const current = await query<CurrentJob>(
      `SELECT COALESCE(property_id, '') AS property_id, COALESCE(address, '') AS address
       FROM platform.jobs
       WHERE notion_id = $1 OR replace(notion_id, '-', '') = replace($1, '-', '')
       LIMIT 1`,
      [jobId],
    );
    const rows = await query<HistoryRow>(
      `SELECT j.notion_id AS job_id, COALESCE(j.property_id, '') AS property_id, COALESCE(j.address, '') AS address,
              COALESCE(c.name, '') AS name, COALESCE(c.phone, '') AS phone, COALESCE(c.email, '') AS email,
              COALESCE(jc.note, '') AS note
       FROM platform.job_contacts jc
       JOIN platform.contacts c ON c.notion_id = jc.contact_id
       JOIN platform.jobs j ON j.notion_id = jc.job_id
       WHERE jc.role = 'other'`,
    );
    const here = rows.filter((row) => row.job_id.replace(/-/g, "").toLowerCase() === jobId.replace(/-/g, "").toLowerCase());
    return sameAddressTemporarySuggestions({
      currentJobId: jobId,
      propertyId: current[0]?.property_id ?? "",
      address: current[0]?.address ?? "",
      alreadyPhones: here.map((row) => row.phone ?? ""),
      rows: rows.map((row) => ({
        jobId: row.job_id,
        propertyId: row.property_id ?? "",
        address: row.address ?? "",
        name: row.name ?? "",
        phone: row.phone ?? "",
        email: row.email ?? "",
        note: row.note ?? "",
      })),
    });
  } catch {
    return [];
  }
}
