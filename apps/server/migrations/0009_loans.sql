-- 0009: the home loan, its rate history, and balances typed in from real statements.

CREATE TABLE loans (
  id                        uuid PRIMARY KEY DEFAULT uuidv7(),
  account_id                uuid NOT NULL UNIQUE REFERENCES accounts (id) ON DELETE RESTRICT,
  lender                    text NOT NULL CHECK (length(trim(lender)) > 0),
  original_principal_cents  bigint NOT NULL CHECK (original_principal_cents > 0),
  settlement_date           date NOT NULL,
  term_months               integer NOT NULL CHECK (term_months BETWEEN 1 AND 1200),
  repayment_type            text NOT NULL
                              CHECK (repayment_type IN ('principal_and_interest', 'interest_only')),
  repayment_frequency       text NOT NULL
                              CHECK (repayment_frequency IN ('weekly', 'fortnightly', 'monthly')),
  scheduled_repayment_cents bigint NOT NULL CHECK (scheduled_repayment_cents > 0),
  created_at                timestamptz(3) NOT NULL DEFAULT now(),
  created_by                uuid REFERENCES users (id) ON DELETE RESTRICT,
  updated_at                timestamptz(3) NOT NULL DEFAULT now(),
  updated_by                uuid REFERENCES users (id) ON DELETE RESTRICT
);

-- A change of rate is a new row; the latest one for a date wins.
CREATE TABLE loan_rates (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  loan_id        uuid NOT NULL REFERENCES loans (id) ON DELETE RESTRICT,
  effective_date date NOT NULL,
  rate_bps       integer NOT NULL CHECK (rate_bps BETWEEN 0 AND 10000),
  note           text NOT NULL DEFAULT '',
  created_at     timestamptz(3) NOT NULL DEFAULT now(),
  created_by     uuid REFERENCES users (id) ON DELETE RESTRICT
);

-- Which loan an offset account offsets.
ALTER TABLE accounts
  ADD COLUMN linked_loan_id uuid REFERENCES loans (id) ON DELETE RESTRICT,
  ADD CHECK (linked_loan_id IS NULL OR type = 'offset');

CREATE TABLE account_statements (
  id             uuid PRIMARY KEY DEFAULT uuidv7(),
  account_id     uuid NOT NULL REFERENCES accounts (id) ON DELETE RESTRICT,
  statement_date date NOT NULL,
  balance_cents  bigint NOT NULL,
  created_at     timestamptz(3) NOT NULL DEFAULT now(),
  created_by     uuid REFERENCES users (id) ON DELETE RESTRICT
);
CREATE INDEX account_statements_account_idx ON account_statements (account_id, statement_date DESC);

CREATE TRIGGER loan_rates_frozen BEFORE UPDATE OR DELETE ON loan_rates
  FOR EACH ROW EXECUTE FUNCTION ledger_block_mutation();
CREATE TRIGGER account_statements_frozen BEFORE UPDATE OR DELETE ON account_statements
  FOR EACH ROW EXECUTE FUNCTION ledger_block_mutation();

-- A balance on a day: the opening balance plus everything dated from then to that day. The loan
-- and offset come only from their own ledger (ADR-004); other accounts from the expense ledger.
CREATE FUNCTION account_balance(wanted uuid, as_of date) RETURNS bigint
LANGUAGE sql STABLE AS $$
  SELECT a.opening_balance_cents + coalesce(
    CASE WHEN a.type IN ('loan', 'offset') THEN
      (SELECT sum(m.amount_cents) FROM mortgage_offset_entries m
        WHERE m.account_id = a.id AND m.entry_date >= a.opening_date AND m.entry_date <= as_of)
    ELSE
      (SELECT sum(f.amount_cents) FROM financial_entries f
        WHERE f.account_id = a.id AND f.entry_date >= a.opening_date AND f.entry_date <= as_of)
    END, 0)::bigint
  FROM accounts a WHERE a.id = wanted
$$;

GRANT SELECT, INSERT, UPDATE ON loans TO hha_app;
GRANT SELECT, INSERT ON loan_rates, account_statements TO hha_app;
GRANT EXECUTE ON FUNCTION account_balance(uuid, date) TO hha_app;
