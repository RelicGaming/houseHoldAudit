-- 0008: recurring bills and the dates they fall due (Data Model: bills, bill_instances).

CREATE TABLE bills (
  id                    uuid PRIMARY KEY DEFAULT uuidv7(),
  name                  text NOT NULL CHECK (length(trim(name)) > 0),
  payee                 text NOT NULL DEFAULT '',
  category_id           uuid REFERENCES categories (id) ON DELETE RESTRICT,
  default_account_id    uuid REFERENCES accounts (id) ON DELETE RESTRICT,
  frequency             text NOT NULL CHECK (frequency IN ('one_off', 'weekly', 'fortnightly',
                          'monthly', 'quarterly', 'half_yearly', 'yearly')),
  anchor_date           date NOT NULL, -- the first due date
  expected_amount_cents bigint NOT NULL CHECK (expected_amount_cents > 0),
  split_mode            text NOT NULL DEFAULT 'household_default'
                          CHECK (split_mode IN ('household_default', 'equal', 'custom')),
  custom_split_bps      jsonb CHECK (custom_split_bps IS NULL OR jsonb_typeof(custom_split_bps) = 'object'),
  remind_days_before    integer NOT NULL DEFAULT 7 CHECK (remind_days_before BETWEEN 0 AND 365),
  active                boolean NOT NULL DEFAULT true,
  created_at            timestamptz(3) NOT NULL DEFAULT now(),
  created_by            uuid REFERENCES users (id) ON DELETE RESTRICT,
  updated_at            timestamptz(3) NOT NULL DEFAULT now(),
  updated_by            uuid REFERENCES users (id) ON DELETE RESTRICT,
  CHECK ((split_mode = 'custom') = (custom_split_bps IS NOT NULL))
);

CREATE TABLE bill_instances (
  id               uuid PRIMARY KEY DEFAULT uuidv7(),
  bill_id          uuid NOT NULL REFERENCES bills (id) ON DELETE RESTRICT,
  due_date         date NOT NULL,
  amount_due_cents bigint NOT NULL CHECK (amount_due_cents > 0),
  status           text NOT NULL DEFAULT 'upcoming'
                     CHECK (status IN ('upcoming', 'part_paid', 'paid', 'skipped')),
  skip_reason      text,
  created_at       timestamptz(3) NOT NULL DEFAULT now(),
  created_by       uuid REFERENCES users (id) ON DELETE RESTRICT, -- null = the daily job
  updated_at       timestamptz(3) NOT NULL DEFAULT now(),
  updated_by       uuid REFERENCES users (id) ON DELETE RESTRICT,
  UNIQUE (bill_id, due_date)
);
CREATE INDEX bill_instances_due_idx ON bill_instances (due_date);

-- Which bill a payment was for. Set when the payment is made; reversals carry it too.
ALTER TABLE financial_entries
  ADD COLUMN bill_instance_id uuid REFERENCES bill_instances (id) ON DELETE RESTRICT;
CREATE INDEX financial_entries_bill_idx ON financial_entries (bill_instance_id)
  WHERE bill_instance_id IS NOT NULL;

GRANT SELECT, INSERT, UPDATE ON bills, bill_instances TO hha_app;
