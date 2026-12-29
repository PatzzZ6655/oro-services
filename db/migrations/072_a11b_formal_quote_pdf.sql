-- A11B: pair a formal quotation PDF with the same immutable online quotation.
-- Run only after 071 is recorded/verified, in a separately approved transaction.
DO $$ BEGIN
  IF to_regclass('platform.quote_formal_pdfs') IS NOT NULL THEN
    RAISE EXCEPTION 'A11B formal PDF table already exists; reconcile first';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM platform.schema_migrations WHERE migration_id='071_a11_link_persistence.sql') THEN
    RAISE EXCEPTION 'A11B requires registered 071';
  END IF;
END $$;

CREATE TABLE platform.quote_formal_pdfs (
  quote_link_id uuid PRIMARY KEY,
  org_id text NOT NULL,
  legal_entity_id text NOT NULL,
  business text NOT NULL,
  snapshot_hash text NOT NULL CHECK (snapshot_hash ~ '^[a-f0-9]{64}$'),
  pdf_sha256 text NOT NULL CHECK (pdf_sha256 ~ '^[a-f0-9]{64}$'),
  source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[a-f0-9]{64}$'),
  source_doc_id text NOT NULL CHECK (source_doc_id ~ '^[A-Za-z0-9_-]{10,150}$'),
  source_revision text NOT NULL CHECK (length(source_revision) BETWEEN 1 AND 512),
  pdf_bytes bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT a11b_pdf_parent FOREIGN KEY (quote_link_id,org_id,legal_entity_id,business)
    REFERENCES platform.quote_links(id,org_id,legal_entity_id,business),
  CONSTRAINT a11b_pdf_bytes CHECK (octet_length(pdf_bytes) BETWEEN 100 AND 5242880
    AND substring(pdf_bytes from 1 for 5)=decode('255044462d','hex')
    AND encode(sha256(pdf_bytes),'hex')=pdf_sha256)
);
CREATE FUNCTION platform.a11b_pdf_insert_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE q platform.quote_links%ROWTYPE;
BEGIN
  SELECT * INTO STRICT q FROM platform.quote_links WHERE id=NEW.quote_link_id FOR UPDATE;
  IF q.status <> 'draft' OR q.snapshot_hash<>NEW.snapshot_hash
    OR q.snapshot_json->'formalPdf'->>'sha256' IS DISTINCT FROM NEW.pdf_sha256
    OR q.snapshot_json->'formalPdf'->>'sourceSha256' IS DISTINCT FROM NEW.source_sha256 THEN
    RAISE EXCEPTION 'A11B PDF snapshot binding mismatch' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER a11b_pdf_insert_guard BEFORE INSERT ON platform.quote_formal_pdfs
  FOR EACH ROW EXECUTE FUNCTION platform.a11b_pdf_insert_check();
CREATE TRIGGER a11b_pdf_immutable BEFORE UPDATE OR DELETE ON platform.quote_formal_pdfs
  FOR EACH ROW EXECUTE FUNCTION platform.a11_append_only();
CREATE TRIGGER a11b_pdf_no_truncate BEFORE TRUNCATE ON platform.quote_formal_pdfs
  FOR EACH STATEMENT EXECUTE FUNCTION platform.a11_append_only();

CREATE FUNCTION platform.a11b_link_pdf_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE q platform.quote_links%ROWTYPE;
BEGIN
  SELECT * INTO STRICT q FROM platform.quote_links WHERE id=NEW.id;
  IF q.snapshot_json ? 'formalPdf' AND q.status<>'draft' AND NOT EXISTS (
    SELECT 1 FROM platform.quote_formal_pdfs p WHERE p.quote_link_id=q.id
    AND p.snapshot_hash=q.snapshot_hash AND p.pdf_sha256=q.snapshot_json->'formalPdf'->>'sha256'
    AND p.source_sha256=q.snapshot_json->'formalPdf'->>'sourceSha256'
  ) THEN RAISE EXCEPTION 'A11B published formal quote requires matching immutable PDF' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER a11b_link_pdf_required AFTER INSERT OR UPDATE ON platform.quote_links
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION platform.a11b_link_pdf_check();
