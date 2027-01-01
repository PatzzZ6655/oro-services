import {runtimeSchemaVerified} from "@/lib/platform/parallel/schema-ready";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sqlStatements, type Query } from "@/lib/jobs/queries";
import type {
  MappedContact,
  MappedDocument,
  MappedInvoice,
  MappedJob,
  MappedProperty,
  MappedQuote,
  MappedWarranty,
} from "@/lib/platform/map";
import { keepJobCreatedAtSql } from "@/lib/platform/jobs/created-at";
import { quoteKeepsDocumentAmount } from "@/lib/jobs-app/quote-amount-store";
import { writeInvoiceWithLifecycle, type InvoiceWriteResult } from "@/lib/platform/invoices/lifecycle-write";
import { runQueryTransaction } from "@/lib/platform/invoices/query-transaction";

function empty(value: string): string | null {
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function day(value: string): string | null {
  const trimmed = value.trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : null;
}

export async function applyPlatformSchema(query: Query, sql?: string): Promise<void> {
  if(await runtimeSchemaVerified(query,"platform"))return;
  const source = sql ?? readFileSync(join(process.cwd(), "db/migrations/004_platform.sql"), "utf8");
  for (const statement of sqlStatements(source)) await query(statement);
}

export async function applyShadowFieldSchema(query: Query, sql?: string): Promise<void> {
  if(await runtimeSchemaVerified(query,"shadowFields"))return;
  const source = sql ?? [
    readFileSync(join(process.cwd(), "db/migrations/006_platform_shadow_fields.sql"), "utf8"),
    readFileSync(join(process.cwd(), "db/migrations/007_platform_schedule_fields.sql"), "utf8"),
    readFileSync(join(process.cwd(), "db/migrations/022_job_contact_party.sql"), "utf8"),
  ].join("\n");
  for (const statement of sqlStatements(source)) await query(statement);
}

export async function upsertProperty(query: Query, row: MappedProperty): Promise<void> {
  await query(
    `INSERT INTO platform.properties (notion_id, business, address, notion_created_at)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (notion_id) DO UPDATE SET business = EXCLUDED.business, address = EXCLUDED.address, notion_created_at = EXCLUDED.notion_created_at, copied_at = now()`,
    [row.notionId, row.business, row.address, empty(row.createdAt)],
  );
}

export async function upsertContact(query: Query, row: MappedContact): Promise<void> {
  try {
    await query(
      `INSERT INTO platform.contacts (notion_id, business, name, phone, email, role, notion_created_at, office_address)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (notion_id) DO UPDATE SET
         business = EXCLUDED.business, name = EXCLUDED.name, phone = EXCLUDED.phone, email = EXCLUDED.email,
         role = EXCLUDED.role, notion_created_at = EXCLUDED.notion_created_at, copied_at = now(),
         office_address = CASE WHEN EXCLUDED.office_address IS NOT NULL AND EXCLUDED.office_address <> '' THEN EXCLUDED.office_address ELSE platform.contacts.office_address END`,
      [row.notionId, row.business, row.name, empty(row.phone), empty(row.email), row.role, empty(row.createdAt), empty(row.officeAddress ?? "")],
    );
  } catch {
    await query(
      `INSERT INTO platform.contacts (notion_id, business, name, phone, email, role, notion_created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (notion_id) DO UPDATE SET
         business = EXCLUDED.business, name = EXCLUDED.name, phone = EXCLUDED.phone, email = EXCLUDED.email,
         role = EXCLUDED.role, notion_created_at = EXCLUDED.notion_created_at, copied_at = now()`,
      [row.notionId, row.business, row.name, empty(row.phone), empty(row.email), row.role, empty(row.createdAt)],
    );
  }
}

export async function upsertJob(query: Query, row: MappedJob): Promise<void> {
  await query(
    `INSERT INTO platform.jobs (
       notion_id, business, title, description, status, priority, contact_state, property_id, customer_id,
       scheduled_at, scheduled_end, google_calendar_event_id, scheduled_email_send, email_thread_id,
       schedule_contact_name, schedule_contact_phone, schedule_recipient, completed_at, departed_at, key_pickup_on,
       keys_returned, keys_returned_at, key_email_status, neighbour_contacted, neighbour_contacted_at, rework,
       intro_email_status, address_url, total_cost_inc_gst, notion_created_at, contact_party, emergency
     ) VALUES (
       $1, $2, $3, $4, $5, $6, $7, $8, $9,
       $10, $11, $12, $13, $14, $15, $16, $17, $18,
       $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31, $32
     )
     ON CONFLICT (notion_id) DO UPDATE SET
       business = EXCLUDED.business, title = EXCLUDED.title, description = EXCLUDED.description, status = EXCLUDED.status,
       priority = EXCLUDED.priority, contact_state = EXCLUDED.contact_state, property_id = EXCLUDED.property_id,
       customer_id = EXCLUDED.customer_id, scheduled_at = EXCLUDED.scheduled_at, scheduled_end = EXCLUDED.scheduled_end,
       google_calendar_event_id = EXCLUDED.google_calendar_event_id, scheduled_email_send = EXCLUDED.scheduled_email_send,
       email_thread_id = EXCLUDED.email_thread_id, schedule_contact_name = EXCLUDED.schedule_contact_name,
       schedule_contact_phone = EXCLUDED.schedule_contact_phone, schedule_recipient = EXCLUDED.schedule_recipient,
       completed_at = EXCLUDED.completed_at,
       departed_at = EXCLUDED.departed_at, key_pickup_on = EXCLUDED.key_pickup_on, keys_returned = EXCLUDED.keys_returned,
       keys_returned_at = EXCLUDED.keys_returned_at, key_email_status = EXCLUDED.key_email_status,
       neighbour_contacted = EXCLUDED.neighbour_contacted, neighbour_contacted_at = EXCLUDED.neighbour_contacted_at,
       rework = EXCLUDED.rework, intro_email_status = EXCLUDED.intro_email_status, address_url = EXCLUDED.address_url,
       total_cost_inc_gst = EXCLUDED.total_cost_inc_gst, ${keepJobCreatedAtSql},
       contact_party = EXCLUDED.contact_party, emergency = EXCLUDED.emergency, copied_at = now()`,
    [
      row.notionId, row.business, row.title, empty(row.description), empty(row.status), empty(row.priority), row.contactState,
      empty(row.propertyId), empty(row.customerId), empty(row.scheduledAt), empty(row.scheduledEnd), empty(row.googleCalendarEventId),
      row.scheduledEmailSent, empty(row.emailThreadId), empty(row.scheduleContactName), empty(row.scheduleContactPhone),
      empty(row.scheduleRecipient), empty(row.completedAt), empty(row.departedAt),
      day(row.keyPickupOn), row.keysReturned, empty(row.keysReturnedAt), empty(row.keyEmailStatus), empty(row.neighbourContacted),
      empty(row.neighbourContactedAt), row.rework,       empty(row.introEmailStatus), empty(row.addressUrl), empty(row.totalCostIncGst), empty(row.createdAt),
      row.contactParty || "tenant", row.emergency === true,
    ],
  );
}

export async function replaceJobContacts(query: Query, jobId: string, links: { contactId: string; role: string }[]): Promise<void> {
  const prior = await query<{ contact_id: string; note: string | null }>(
    `SELECT contact_id, COALESCE(note, '') AS note FROM platform.job_contacts WHERE job_id = $1`,
    [jobId],
  ).catch(() => [] as { contact_id: string; note: string | null }[]);
  const notes = new Map(prior.map((row) => [row.contact_id, row.note ?? ""]));
  await query(`DELETE FROM platform.job_contacts WHERE job_id = $1`, [jobId]);
  const seen = new Set<string>();
  for (const link of links) {
    if (seen.has(link.contactId)) continue;
    seen.add(link.contactId);
    const note = notes.get(link.contactId) ?? "";
    const saved = await query(
      `INSERT INTO platform.job_contacts (job_id, contact_id, role, note) VALUES ($1, $2, $3, $4)`,
      [jobId, link.contactId, link.role, note],
    ).then(() => true).catch(() => false);
    if (!saved) {
      await query(
        `INSERT INTO platform.job_contacts (job_id, contact_id, role) VALUES ($1, $2, $3)`,
        [jobId, link.contactId, link.role],
      );
    }
  }
}

export async function upsertQuote(query: Query, row: MappedQuote): Promise<void> {
  const keepAmount = await quoteKeepsDocumentAmount(query, row.notionId);
  await query(
    `INSERT INTO platform.quotes (
       notion_id, business, quote_number, job_id, property_id, customer_id, status, pricing_type, selected_option,
       issue_date, quoted_amount_ex_gst, option_a_min, option_a_max, option_b_min, option_b_max, note, notion_created_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
     ON CONFLICT (notion_id) DO UPDATE SET
       business = EXCLUDED.business, quote_number = EXCLUDED.quote_number, job_id = EXCLUDED.job_id,
       property_id = EXCLUDED.property_id, customer_id = EXCLUDED.customer_id, status = EXCLUDED.status,
       pricing_type = EXCLUDED.pricing_type, selected_option = EXCLUDED.selected_option, issue_date = EXCLUDED.issue_date,
       quoted_amount_ex_gst = CASE WHEN $18 THEN platform.quotes.quoted_amount_ex_gst ELSE EXCLUDED.quoted_amount_ex_gst END, option_a_min = EXCLUDED.option_a_min,
       option_a_max = EXCLUDED.option_a_max, option_b_min = EXCLUDED.option_b_min, option_b_max = EXCLUDED.option_b_max,
       note = EXCLUDED.note, notion_created_at = EXCLUDED.notion_created_at, copied_at = now()`,
    [
      row.notionId, row.business, row.quoteNumber, empty(row.jobId), empty(row.propertyId), empty(row.customerId),
      empty(row.status), empty(row.pricingType), empty(row.selectedOption), day(row.issueDate), empty(row.quotedAmountExGst),
      empty(row.optionAMin), empty(row.optionAMax), empty(row.optionBMin), empty(row.optionBMax), empty(row.note), empty(row.createdAt),
      keepAmount,
    ],
  );
}

export async function upsertInvoice(query: Query, row: MappedInvoice): Promise<InvoiceWriteResult> {
  const amount = empty(row.amountExGst);
  return writeInvoiceWithLifecycle({
    query,
    notionId: row.notionId,
    business: row.business,
    status: empty(row.status),
    paidDate: day(row.paidDate),
    amountExGst: amount,
    source: "copy_platform",
    invoiceNumber: row.invoiceNumber,
    jobId: empty(row.jobId),
    propertyId: empty(row.propertyId),
    customerId: empty(row.customerId),
    invoiceType: empty(row.invoiceType),
    issueDate: day(row.issueDate),
    reminderSend: row.reminderSend,
    pmEmail: empty(row.pmEmail),
    createdAt: empty(row.createdAt),
    legacyWrite: async (resolvedNotionId, query) => {
      await query(
        `INSERT INTO platform.invoices (
           notion_id, business, invoice_number, job_id, property_id, customer_id, status, invoice_type,
           issue_date, paid_date, amount_ex_gst, reminder_send, pm_email, notion_created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         ON CONFLICT (notion_id) DO UPDATE SET
           invoice_number = CASE WHEN coalesce(platform.invoices.business, '') <> coalesce(EXCLUDED.business, '') THEN platform.invoices.invoice_number ELSE EXCLUDED.invoice_number END,
           job_id = CASE WHEN coalesce(platform.invoices.business, '') <> coalesce(EXCLUDED.business, '') THEN platform.invoices.job_id ELSE EXCLUDED.job_id END,
           property_id = CASE WHEN coalesce(platform.invoices.business, '') <> coalesce(EXCLUDED.business, '') THEN platform.invoices.property_id ELSE EXCLUDED.property_id END,
           customer_id = CASE WHEN coalesce(platform.invoices.business, '') <> coalesce(EXCLUDED.business, '') THEN platform.invoices.customer_id ELSE EXCLUDED.customer_id END,
           status = CASE
             WHEN coalesce(platform.invoices.business, '') <> coalesce(EXCLUDED.business, '') THEN platform.invoices.status
             WHEN lower(coalesce(platform.invoices.status, '')) LIKE 'paid%' AND lower(coalesce(EXCLUDED.status, '')) NOT LIKE 'paid%' THEN platform.invoices.status
             ELSE EXCLUDED.status
           END,
           invoice_type = CASE WHEN coalesce(platform.invoices.business, '') <> coalesce(EXCLUDED.business, '') THEN platform.invoices.invoice_type ELSE EXCLUDED.invoice_type END,
           issue_date = CASE WHEN coalesce(platform.invoices.business, '') <> coalesce(EXCLUDED.business, '') THEN platform.invoices.issue_date ELSE EXCLUDED.issue_date END,
           paid_date = CASE
             WHEN coalesce(platform.invoices.business, '') <> coalesce(EXCLUDED.business, '') THEN platform.invoices.paid_date
             WHEN coalesce(platform.invoices.paid_date, '') <> '' AND coalesce(EXCLUDED.paid_date, '') = '' THEN platform.invoices.paid_date
             ELSE EXCLUDED.paid_date
           END,
           amount_ex_gst = CASE
             WHEN coalesce(platform.invoices.business, '') <> coalesce(EXCLUDED.business, '') THEN platform.invoices.amount_ex_gst
             WHEN EXCLUDED.amount_ex_gst IS NULL THEN platform.invoices.amount_ex_gst
             WHEN platform.invoices.amount_ex_gst IS NOT NULL THEN platform.invoices.amount_ex_gst
             ELSE EXCLUDED.amount_ex_gst
           END,
           reminder_send = CASE WHEN coalesce(platform.invoices.business, '') <> coalesce(EXCLUDED.business, '') THEN platform.invoices.reminder_send ELSE EXCLUDED.reminder_send END,
           pm_email = CASE WHEN coalesce(platform.invoices.business, '') <> coalesce(EXCLUDED.business, '') THEN platform.invoices.pm_email ELSE EXCLUDED.pm_email END,
           notion_created_at = CASE WHEN coalesce(platform.invoices.business, '') <> coalesce(EXCLUDED.business, '') THEN platform.invoices.notion_created_at ELSE EXCLUDED.notion_created_at END,
           copied_at = now()
         WHERE coalesce(platform.invoices.business, '') = '' OR platform.invoices.business = EXCLUDED.business
         RETURNING notion_id, business`,
        [
          resolvedNotionId, row.business, row.invoiceNumber, empty(row.jobId), empty(row.propertyId), empty(row.customerId),
          empty(row.status), empty(row.invoiceType), day(row.issueDate), day(row.paidDate), amount,
          row.reminderSend, empty(row.pmEmail), empty(row.createdAt),
        ],
      );
    },
  });
}

export async function upsertWarranty(query: Query, row: MappedWarranty): Promise<void> {
  await query(
    `INSERT INTO platform.warranties (
       notion_id, business, warranty_number, job_id, status, aftercare_stage, start_date, last_aftercare_completed, notion_created_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (notion_id) DO UPDATE SET
       business = EXCLUDED.business, warranty_number = EXCLUDED.warranty_number, job_id = EXCLUDED.job_id,
       status = EXCLUDED.status, aftercare_stage = EXCLUDED.aftercare_stage, start_date = EXCLUDED.start_date,
       last_aftercare_completed = EXCLUDED.last_aftercare_completed, notion_created_at = EXCLUDED.notion_created_at, copied_at = now()`,
    [
      row.notionId, row.business, row.warrantyNumber, empty(row.jobId), empty(row.status), empty(row.aftercareStage),
      day(row.startDate), day(row.lastAftercareCompleted), empty(row.createdAt),
    ],
  );
}

export async function replaceDocuments(query: Query, parentKind: string, parentId: string, documents: MappedDocument[]): Promise<void> {
  await query(`DELETE FROM platform.documents WHERE parent_kind = $1 AND parent_id = $2`, [parentKind, parentId]);
  for (const document of documents) {
    await query(
      `INSERT INTO platform.documents (id, business, parent_kind, parent_id, label, external_id, url)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [document.id, document.business, document.parentKind, document.parentId, document.label, empty(document.externalId), empty(document.url)],
    );
  }
}

export async function replaceInvoiceDocuments(query: Query, business: string, parentId: string, documents: MappedDocument[]): Promise<void> {
  await runQueryTransaction(query, async (tx) => {
    await tx(
      `DELETE FROM platform.documents
       WHERE business = $1
         AND parent_kind = 'invoice'
         AND (parent_id = $2 OR replace(parent_id, '-', '') = replace($2, '-', ''))`,
      [business, parentId],
    );
    for (const document of documents) {
      if (!document.externalId && !document.url) continue;
      const inserted = await tx<{ id: string }>(
        `INSERT INTO platform.documents (id, business, parent_kind, parent_id, label, external_id, url)
         VALUES ($1, $2, 'invoice', $3, $4, $5, $6)
         ON CONFLICT (id) DO UPDATE SET external_id = EXCLUDED.external_id, url = EXCLUDED.url, copied_at = now()
         WHERE platform.documents.business = EXCLUDED.business
           AND platform.documents.parent_kind = 'invoice'
           AND (platform.documents.parent_id = EXCLUDED.parent_id OR replace(platform.documents.parent_id, '-', '') = replace(EXCLUDED.parent_id, '-', ''))
         RETURNING id`,
        [document.id, business, parentId, document.label, empty(document.externalId), empty(document.url)],
      );
      if (inserted.length !== 1) {
        throw Object.assign(new Error("invoice attachment write crossed entity ownership"), { code: "A2_ENTITY_CONFLICT" });
      }
    }
  });
}
