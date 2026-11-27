-- 0005: the expense ledger (Data Model: financial_entries, ADR-004). Money is append-only.

CREATE TABLE financial_entries (
  id                uuid PRIMARY KEY DEFAULT uuidv7(),
  entry_date        date NOT NULL,                       -- the day it happened
  account_id        uuid NOT NULL REFERENCES accounts (id) ON DELETE RESTRICT,
  amount_cents      bigint NOT NULL CHECK (amount_cents <> 0), -- − money out, + money in
  kind              text NOT NULL CHECK (kind IN
                      ('expense', 'bill_payment', 'income', 'refund', 'adjustment', 'reversal')),
  paid_by_user_id   uuid REFERENCES users (id) ON DELETE RESTRICT, -- null = the joint pool
  reverses_entry_id uuid UNIQUE REFERENCES financial_entries (id) ON DELETE RESTRICT,
  replaces_entry_id uuid UNIQUE REFERENCES financial_entries (id) ON DELETE RESTRICT,
  payee             text NOT NULL DEFAULT '',
  description       text NOT NULL DEFAULT '',
  category_id       uuid REFERENCES categories (id) ON DELETE RESTRICT,
  created_at        timestamptz(3) NOT NULL DEFAULT now(),
  created_by        uuid REFERENCES users (id) ON DELETE RESTRICT,
  updated_at        timestamptz(3) NOT NULL DEFAULT now(),
  updated_by        uuid REFERENCES users (id) ON DELETE RESTRICT,
  CHECK ((kind = 'reversal') = (reverses_entry_id IS NOT NULL)),
  CHECK (kind NOT IN ('expense', 'bill_payment') OR amount_cents < 0),
  CHECK (kind NOT IN ('income', 'refund') OR amount_cents > 0)
);
CREATE INDEX financial_entries_date_idx ON financial_entries (entry_date DESC, id DESC);
CREATE INDEX financial_entries_account_idx ON financial_entries (account_id, entry_date);

-- Who should carry the cost. Written with the entry and never changed.
CREATE TABLE entry_splits (
  entry_id    uuid NOT NULL REFERENCES financial_entries (id) ON DELETE RESTRICT,
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  share_cents bigint NOT NULL CHECK (share_cents > 0),
  PRIMARY KEY (entry_id, user_id)
);

-- Shared by every money table: nothing is deleted, and some rows never change at all.
CREATE FUNCTION ledger_block_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'financial history cannot be % (table %)',
    CASE TG_OP WHEN 'UPDATE' THEN 'changed' ELSE 'deleted' END, TG_TABLE_NAME
    USING ERRCODE = 'restrict_violation';
END $$;

CREATE TRIGGER financial_entries_no_delete BEFORE DELETE ON financial_entries
  FOR EACH ROW EXECUTE FUNCTION ledger_block_mutation();
CREATE TRIGGER financial_entries_no_truncate BEFORE TRUNCATE ON financial_entries
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_block_mutation();
CREATE TRIGGER entry_splits_frozen BEFORE UPDATE OR DELETE ON entry_splits
  FOR EACH ROW EXECUTE FUNCTION ledger_block_mutation();
CREATE TRIGGER entry_splits_no_truncate BEFORE TRUNCATE ON entry_splits
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_block_mutation();

-- The money columns are frozen; payee, description and category may be edited.
CREATE FUNCTION financial_entries_freeze() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.entry_date, NEW.account_id, NEW.amount_cents, NEW.kind, NEW.paid_by_user_id,
      NEW.reverses_entry_id, NEW.replaces_entry_id, NEW.created_at, NEW.created_by)
     IS DISTINCT FROM
     (OLD.id, OLD.entry_date, OLD.account_id, OLD.amount_cents, OLD.kind, OLD.paid_by_user_id,
      OLD.reverses_entry_id, OLD.replaces_entry_id, OLD.created_at, OLD.created_by) THEN
    RAISE EXCEPTION 'the money in an entry cannot be changed; reverse or correct it instead'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER financial_entries_freeze BEFORE UPDATE ON financial_entries
  FOR EACH ROW EXECUTE FUNCTION financial_entries_freeze();

-- A reversal is exactly the opposite of one ordinary entry.
CREATE FUNCTION financial_entries_check_reversal() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target financial_entries;
BEGIN
  SELECT * INTO target FROM financial_entries WHERE id = NEW.reverses_entry_id;
  IF target.id IS NULL OR target.kind = 'reversal'
     OR NEW.account_id <> target.account_id
     OR NEW.amount_cents <> -target.amount_cents
     OR NEW.entry_date <> target.entry_date THEN
    RAISE EXCEPTION 'a reversal must undo one ordinary entry exactly'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER financial_entries_reversal BEFORE INSERT ON financial_entries
  FOR EACH ROW WHEN (NEW.reverses_entry_id IS NOT NULL)
  EXECUTE FUNCTION financial_entries_check_reversal();

-- Checked at commit: costs are fully shared out; income and adjustments are not split.
CREATE FUNCTION check_entry_splits() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  wanted uuid := CASE TG_TABLE_NAME WHEN 'entry_splits' THEN (to_jsonb(NEW) ->> 'entry_id')::uuid
                                    ELSE (to_jsonb(NEW) ->> 'id')::uuid END;
  entry  financial_entries;
  kind_  text;
  total  numeric;
BEGIN
  SELECT * INTO entry FROM financial_entries WHERE id = wanted;
  kind_ := entry.kind;
  IF kind_ = 'reversal' THEN
    SELECT kind INTO kind_ FROM financial_entries WHERE id = entry.reverses_entry_id;
  END IF;
  SELECT coalesce(sum(share_cents), 0) INTO total FROM entry_splits WHERE entry_id = wanted;
  IF total <> (CASE WHEN kind_ IN ('expense', 'bill_payment', 'refund')
                    THEN abs(entry.amount_cents) ELSE 0 END) THEN
    RAISE EXCEPTION 'shares of % cents do not match entry %', total, wanted
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER financial_entries_shares AFTER INSERT ON financial_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_entry_splits();
CREATE CONSTRAINT TRIGGER entry_splits_shares AFTER INSERT ON entry_splits
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_entry_splits();

GRANT SELECT, INSERT ON financial_entries, entry_splits TO hha_app;
GRANT UPDATE (payee, description, category_id, updated_at, updated_by)
  ON financial_entries TO hha_app;
