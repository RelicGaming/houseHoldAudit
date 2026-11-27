-- 0004: accounts and categories (Data Model: Money).

CREATE TABLE accounts (
  id                    uuid PRIMARY KEY DEFAULT uuidv7(),
  name                  text NOT NULL CHECK (length(trim(name)) > 0),
  type                  text NOT NULL CHECK (type IN
                          ('transaction', 'offset', 'loan', 'savings', 'credit_card', 'personal_external')),
  owner_user_id         uuid REFERENCES users (id) ON DELETE RESTRICT, -- null = joint
  institution           text,
  last4                 text CHECK (last4 ~ '^[0-9]{4}$'), -- display only; full numbers are never stored
  opening_balance_cents bigint NOT NULL DEFAULT 0,
  opening_date          date NOT NULL,
  tracks_balance        boolean NOT NULL,
  archived_at           timestamptz(3),
  created_at            timestamptz(3) NOT NULL DEFAULT now(),
  created_by            uuid REFERENCES users (id) ON DELETE RESTRICT,
  updated_at            timestamptz(3) NOT NULL DEFAULT now(),
  updated_by            uuid REFERENCES users (id) ON DELETE RESTRICT,
  -- Someone's own outside account only records who paid.
  CHECK (tracks_balance = (type <> 'personal_external'))
);

CREATE TABLE categories (
  id          uuid PRIMARY KEY DEFAULT uuidv7(),
  name        text NOT NULL CHECK (length(trim(name)) > 0),
  applies_to  text NOT NULL CHECK (applies_to IN ('money', 'project')),
  parent_id   uuid REFERENCES categories (id) ON DELETE RESTRICT,
  archived_at timestamptz(3),
  created_at  timestamptz(3) NOT NULL DEFAULT now(),
  created_by  uuid REFERENCES users (id) ON DELETE RESTRICT, -- null = came with the app
  updated_at  timestamptz(3) NOT NULL DEFAULT now(),
  updated_by  uuid REFERENCES users (id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX categories_name_idx ON categories (applies_to, lower(name));

INSERT INTO categories (name, applies_to)
SELECT name, 'money' FROM unnest(ARRAY[
  'Council rates', 'Insurance', 'Electricity', 'Water', 'Internet', 'Repairs', 'Garden',
  'Upgrades', 'Furniture & appliances', 'Mortgage']) AS name;
INSERT INTO categories (name, applies_to)
SELECT name, 'project' FROM unnest(ARRAY[
  'Upgrade', 'Repair', 'Maintenance', 'Garden', 'Purchase', 'Bill/Finance']) AS name;

-- Archived, never deleted.
GRANT SELECT, INSERT, UPDATE ON accounts, categories TO hha_app;
