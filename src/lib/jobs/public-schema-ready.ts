import type { Query } from "@/lib/jobs/queries";

// These features share DATABASE_URL, not the platform connector. Their tables
// must be installed by reviewed maintenance, never by a customer/worker action.
export const publicRuntimeContracts = {
  jobs: {
    tables: { jobs: ["id", "company", "job_number", "client_name", "phone", "email", "address", "status", "created_by", "created_at"], job_reports: ["id", "job_id", "form_type", "drive_file_id", "drive_url", "answers", "submitted_by", "submitted_at"] },
    indexes: { jobs_client_address: "jobs", job_reports_lookup: "job_reports" },
    sequences: ["job_number_seq"],
  },
  drawings: {
    tables: {
      staff_drawings: ["id", "title", "owner_email", "created_at", "updated_at", "deleted_at", "body", "image_gf", "image_ff", "geometry_hash", "version_at"],
      staff_drawing_versions: ["id", "drawing_id", "saved_at", "payload", "body", "image_gf", "image_ff", "geometry_hash"],
      staff_drawing_images: ["hash", "content", "byte_size"],
    },
    indexes: { staff_drawings_owner: "staff_drawings", staff_drawing_versions_lookup: "staff_drawing_versions" },
    sequences: [],
  },
  waterSteps: {
    tables: { staff_water_steps: ["id", "owner_email", "address", "authority", "scenario", "body", "updated_at"] },
    indexes: { staff_water_steps_owner: "staff_water_steps" },
    sequences: [],
  },
  contacts: {
    tables: { contacts_google_grant: ["id", "email", "refresh_token", "connected_at"], contacts_google_audit: ["id", "at", "actor", "job_id", "action", "contact_name", "address", "detail"] },
    indexes: {},
    sequences: [],
  },
  enquiryRate: {
    tables: { enquiry_rate: ["ip", "at"] },
    indexes: { enquiry_rate_ip_at: "enquiry_rate" },
    sequences: [],
  },
} as const;

export type PublicRuntimeGroup = keyof typeof publicRuntimeContracts;
type Readiness = { ready: boolean };

// The unqualified SQL used by the existing features must actually resolve to
// the expected public objects. Matching names in another schema are not proof.
export const publicRuntimeProbe = `
WITH tables AS (
 SELECT t.key AS name, c.value AS col FROM jsonb_each($1::jsonb) t
 CROSS JOIN LATERAL jsonb_array_elements_text(t.value) c
), indexes AS (
 SELECT key AS name, value AS tbl FROM jsonb_each_text($2::jsonb)
), sequences AS (
 SELECT value AS name FROM jsonb_array_elements_text($3::jsonb)
)
SELECT (
 NOT EXISTS (SELECT 1 FROM tables r WHERE NOT EXISTS (
 SELECT 1 FROM pg_catalog.pg_namespace n
 JOIN pg_catalog.pg_class t ON t.relnamespace=n.oid
 JOIN pg_catalog.pg_attribute a ON a.attrelid=t.oid
 WHERE n.nspname='public' AND t.relname=r.name AND t.relkind IN('r','p')
 AND pg_catalog.pg_table_is_visible(t.oid)
 AND a.attname=r.col AND a.attnum>0 AND NOT a.attisdropped))
 AND NOT EXISTS (SELECT 1 FROM indexes r WHERE NOT EXISTS (
 SELECT 1 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class t ON t.oid=i.indrelid
 JOIN pg_catalog.pg_class x ON x.oid=i.indexrelid
 JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
 WHERE n.nspname='public' AND t.relname=r.tbl AND x.relname=r.name AND i.indisvalid AND i.indisready))
 AND NOT EXISTS (SELECT 1 FROM sequences r WHERE NOT EXISTS (
 SELECT 1 FROM pg_catalog.pg_class t JOIN pg_catalog.pg_namespace n ON n.oid=t.relnamespace
 WHERE n.nspname='public' AND t.relname=r.name AND t.relkind='S' AND pg_catalog.pg_table_is_visible(t.oid)))
) AS ready`;

export async function assertPublicRuntimeSchema(query: Query, group: PublicRuntimeGroup): Promise<void> {
  const {tables, indexes, sequences} = publicRuntimeContracts[group];
  const rows = await query<Readiness>(publicRuntimeProbe, [JSON.stringify(tables), JSON.stringify(indexes), JSON.stringify(sequences)]);
  if (rows.length !== 1 || rows[0]?.ready !== true) throw new Error("Staff database schema is not ready. Reviewed maintenance required.");
}

// Retry an unavailable schema after an explicitly provisioned migration or
// transient connection error. Never cache a rejected readiness promise.
export function publicRuntimeCheck(group: PublicRuntimeGroup): (query: Query) => Promise<void> {
  let ready: Promise<void> | null = null;
  return query => {
    if (!ready) ready = assertPublicRuntimeSchema(query, group).catch(error => {
      ready = null;
      throw error;
    });
    return ready;
  };
}
