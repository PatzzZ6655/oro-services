-- Allow aftercare warranty backups in the Notion outbox.
-- Additive only. Apply on br-soft-paper-a7pdzxfd, never production.

ALTER TABLE platform.notion_backup_outbox DROP CONSTRAINT IF EXISTS notion_backup_outbox_kind_check;
ALTER TABLE platform.notion_backup_outbox
  ADD CONSTRAINT notion_backup_outbox_kind_check
  CHECK (kind IN ('job', 'contact', 'quote', 'invoice', 'visit', 'warranty'));
