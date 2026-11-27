-- 0006: movements on the loan and offset accounts (ADR-004). The only source of their balances.

CREATE TABLE mortgage_offset_entries (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  entry_date         date NOT NULL,
  account_id         uuid NOT NULL REFERENCES accounts (id) ON DELETE RESTRICT,
  -- Signed from the account's point of view: + raises its balance, − lowers it.
  amount_cents       bigint NOT NULL CHECK (amount_cents <> 0),
  kind               text NOT NULL CHECK (kind IN ('repayment', 'extra_repayment', 'interest', 'fee',
                       'redraw', 'offset_deposit', 'offset_withdrawal', 'adjustment', 'reversal')),
  transfer_group_id  uuid, -- ties the two legs of one movement
  principal_cents    bigint CHECK (principal_cents >= 0),
  interest_cents     bigint CHECK (interest_cents >= 0),
  paid_by_user_id    uuid REFERENCES users (id) ON DELETE RESTRICT,
  financial_entry_id uuid UNIQUE REFERENCES financial_entries (id) ON DELETE RESTRICT,
  reverses_entry_id  uuid UNIQUE REFERENCES mortgage_offset_entries (id) ON DELETE RESTRICT,
  replaces_entry_id  uuid UNIQUE REFERENCES mortgage_offset_entries (id) ON DELETE RESTRICT,
  description        text NOT NULL DEFAULT '',
  created_at         timestamptz(3) NOT NULL DEFAULT now(),
  created_by         uuid REFERENCES users (id) ON DELETE RESTRICT,
  updated_at         timestamptz(3) NOT NULL DEFAULT now(),
  updated_by         uuid REFERENCES users (id) ON DELETE RESTRICT,
  CHECK ((kind = 'reversal') = (reverses_entry_id IS NOT NULL))
);
CREATE INDEX mortgage_offset_date_idx ON mortgage_offset_entries (entry_date DESC, id DESC);
CREATE INDEX mortgage_offset_account_idx ON mortgage_offset_entries (account_id, entry_date);
CREATE INDEX mortgage_offset_group_idx ON mortgage_offset_entries (transfer_group_id);

CREATE TRIGGER mortgage_offset_no_delete BEFORE DELETE ON mortgage_offset_entries
  FOR EACH ROW EXECUTE FUNCTION ledger_block_mutation();
CREATE TRIGGER mortgage_offset_no_truncate BEFORE TRUNCATE ON mortgage_offset_entries
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_block_mutation();

CREATE FUNCTION mortgage_offset_freeze() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.entry_date, NEW.account_id, NEW.amount_cents, NEW.kind, NEW.transfer_group_id,
      NEW.principal_cents, NEW.interest_cents, NEW.paid_by_user_id, NEW.financial_entry_id,
      NEW.reverses_entry_id, NEW.replaces_entry_id, NEW.created_at, NEW.created_by)
     IS DISTINCT FROM
     (OLD.id, OLD.entry_date, OLD.account_id, OLD.amount_cents, OLD.kind, OLD.transfer_group_id,
      OLD.principal_cents, OLD.interest_cents, OLD.paid_by_user_id, OLD.financial_entry_id,
      OLD.reverses_entry_id, OLD.replaces_entry_id, OLD.created_at, OLD.created_by) THEN
    RAISE EXCEPTION 'the money in a movement cannot be changed; reverse or correct it instead'
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER mortgage_offset_freeze BEFORE UPDATE ON mortgage_offset_entries
  FOR EACH ROW EXECUTE FUNCTION mortgage_offset_freeze();

-- What may be written: each kind on the right account with the right sign, reversals that
-- mirror their entry, and bridge rows that match their expense.
CREATE FUNCTION mortgage_offset_check_row() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  account_type text;
  target       mortgage_offset_entries;
  fits         boolean;
BEGIN
  SELECT type INTO account_type FROM accounts WHERE id = NEW.account_id;
  IF NEW.kind = 'reversal' THEN
    SELECT * INTO target FROM mortgage_offset_entries WHERE id = NEW.reverses_entry_id;
    fits := target.id IS NOT NULL AND target.kind <> 'reversal'
      AND NEW.account_id = target.account_id
      AND NEW.amount_cents = -target.amount_cents
      AND NEW.entry_date = target.entry_date;
  ELSIF account_type = 'loan' THEN
    fits := CASE
      WHEN NEW.kind IN ('repayment', 'extra_repayment') THEN NEW.amount_cents < 0
      WHEN NEW.kind IN ('interest', 'fee', 'redraw') THEN NEW.amount_cents > 0
      ELSE NEW.kind = 'adjustment'
    END;
  ELSIF account_type = 'offset' THEN
    fits := CASE
      WHEN NEW.kind IN ('offset_withdrawal', 'repayment', 'extra_repayment', 'fee')
        THEN NEW.amount_cents < 0
      WHEN NEW.kind IN ('offset_deposit', 'redraw') THEN NEW.amount_cents > 0
      ELSE NEW.kind = 'adjustment'
    END;
  ELSE
    fits := false;
  END IF;
  IF NOT coalesce(fits, false) THEN
    RAISE EXCEPTION 'a % of % cents does not fit that account', NEW.kind, NEW.amount_cents
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.financial_entry_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM financial_entries f
     WHERE f.id = NEW.financial_entry_id AND f.account_id = NEW.account_id
       AND f.amount_cents = NEW.amount_cents AND f.entry_date = NEW.entry_date) THEN
    RAISE EXCEPTION 'an offset movement must match its expense' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER mortgage_offset_check_row BEFORE INSERT ON mortgage_offset_entries
  FOR EACH ROW EXECUTE FUNCTION mortgage_offset_check_row();

-- Checked at commit: nothing is spent from the offset without the offset ledger knowing.
CREATE FUNCTION financial_entries_check_bridge() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND type = 'offset')
     AND NOT EXISTS (SELECT 1 FROM mortgage_offset_entries WHERE financial_entry_id = NEW.id) THEN
    RAISE EXCEPTION 'entry % is on the offset account but has no offset movement', NEW.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER financial_entries_bridge AFTER INSERT ON financial_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION financial_entries_check_bridge();

GRANT SELECT, INSERT ON mortgage_offset_entries TO hha_app;
GRANT UPDATE (description, updated_at, updated_by) ON mortgage_offset_entries TO hha_app;
