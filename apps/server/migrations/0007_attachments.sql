-- 0007: receipts and other files (Data Model: attachments). Files never change.

CREATE TABLE attachments (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  sha256        char(64) NOT NULL UNIQUE CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  original_name text NOT NULL,
  mime_type     text NOT NULL CHECK (mime_type IN
                  ('application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/heic')),
  size_bytes    bigint NOT NULL CHECK (size_bytes > 0),
  storage_key   text NOT NULL,
  uploaded_by   uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  uploaded_at   timestamptz(3) NOT NULL DEFAULT now()
);

-- What a file belongs to. Unlinking marks the row; it is never removed.
CREATE TABLE attachment_links (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  attachment_id      uuid NOT NULL REFERENCES attachments (id) ON DELETE RESTRICT,
  financial_entry_id uuid NOT NULL REFERENCES financial_entries (id) ON DELETE RESTRICT,
  created_by         uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at         timestamptz(3) NOT NULL DEFAULT now(),
  unlinked_at        timestamptz(3),
  unlinked_by        uuid REFERENCES users (id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX attachment_links_entry_idx
  ON attachment_links (financial_entry_id, attachment_id) WHERE unlinked_at IS NULL;

CREATE TRIGGER attachments_frozen BEFORE UPDATE OR DELETE ON attachments
  FOR EACH ROW EXECUTE FUNCTION ledger_block_mutation();
CREATE TRIGGER attachments_no_truncate BEFORE TRUNCATE ON attachments
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_block_mutation();
CREATE TRIGGER attachment_links_no_delete BEFORE DELETE ON attachment_links
  FOR EACH ROW EXECUTE FUNCTION ledger_block_mutation();
CREATE TRIGGER attachment_links_no_truncate BEFORE TRUNCATE ON attachment_links
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_block_mutation();

CREATE FUNCTION attachment_links_only_unlink() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.unlinked_at IS NOT NULL
     OR (to_jsonb(NEW) - 'unlinked_at' - 'unlinked_by')
        IS DISTINCT FROM (to_jsonb(OLD) - 'unlinked_at' - 'unlinked_by') THEN
    RAISE EXCEPTION 'a link can only be unlinked, once' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER attachment_links_only_unlink BEFORE UPDATE ON attachment_links
  FOR EACH ROW EXECUTE FUNCTION attachment_links_only_unlink();

GRANT SELECT, INSERT ON attachments, attachment_links TO hha_app;
GRANT UPDATE (unlinked_at, unlinked_by) ON attachment_links TO hha_app;
