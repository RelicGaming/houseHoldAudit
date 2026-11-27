-- 0011: comments and questions (Data Model: notes). Slice 3 adds projects and tasks as targets,
-- and uses the other two kinds.

CREATE TABLE notes (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  parent_note_id     uuid REFERENCES notes (id) ON DELETE RESTRICT, -- replies, one level deep
  financial_entry_id uuid REFERENCES financial_entries (id) ON DELETE RESTRICT,
  bill_id            uuid REFERENCES bills (id) ON DELETE RESTRICT,
  author_user_id     uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  kind               text NOT NULL
                       CHECK (kind IN ('comment', 'question', 'condition', 'change_request')),
  body_md            text NOT NULL CHECK (length(trim(body_md)) > 0),
  resolution         text CHECK (resolution IN ('open', 'resolved', 'wont_do')),
  resolved_by        uuid REFERENCES users (id) ON DELETE RESTRICT,
  resolved_at        timestamptz(3),
  edited_at          timestamptz(3),
  retracted_at       timestamptz(3), -- hidden in the app; the words stay in the audit log
  created_at         timestamptz(3) NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(financial_entry_id, bill_id) = 1),
  CHECK ((kind = 'comment') = (resolution IS NULL))
);
CREATE INDEX notes_entry_idx ON notes (financial_entry_id) WHERE financial_entry_id IS NOT NULL;
CREATE INDEX notes_bill_idx ON notes (bill_id) WHERE bill_id IS NOT NULL;

CREATE TRIGGER notes_no_delete BEFORE DELETE ON notes
  FOR EACH ROW EXECUTE FUNCTION ledger_block_mutation();
CREATE TRIGGER notes_no_truncate BEFORE TRUNCATE ON notes
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_block_mutation();

GRANT SELECT, INSERT ON notes TO hha_app;
GRANT UPDATE (body_md, resolution, resolved_by, resolved_at, edited_at, retracted_at)
  ON notes TO hha_app;
