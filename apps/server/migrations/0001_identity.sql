-- 0001: household, people and sign-in.
-- Runs as hha_owner (the schema owner). The app connects as hha_app, which only gets the
-- privileges granted at the bottom of each migration.

CREATE EXTENSION IF NOT EXISTS citext;

-- Exactly one household row.
CREATE TABLE household (
  id                 uuid PRIMARY KEY DEFAULT uuidv7(),
  singleton          boolean NOT NULL DEFAULT true UNIQUE CHECK (singleton),
  name               text NOT NULL CHECK (length(trim(name)) > 0),
  currency           char(3) NOT NULL DEFAULT 'AUD' CHECK (currency = 'AUD'),
  timezone           text NOT NULL DEFAULT 'Australia/Brisbane',
  -- D4: unanimous among those who vote; re-vote when the estimate moves past a threshold.
  vote_rule          text NOT NULL DEFAULT 'unanimous' CHECK (vote_rule IN ('unanimous', 'majority')),
  revote_enabled     boolean NOT NULL DEFAULT true,
  revote_change_bps  integer NOT NULL DEFAULT 1000 CHECK (revote_change_bps BETWEEN 1 AND 100000),
  -- D3: equal thirds by default, overridable per entry or bill.
  default_split_mode text NOT NULL DEFAULT 'equal' CHECK (default_split_mode IN ('equal', 'custom')),
  default_split_bps  jsonb CHECK (default_split_bps IS NULL OR jsonb_typeof(default_split_bps) = 'object'),
  require_totp       boolean NOT NULL DEFAULT false,
  created_at         timestamptz(3) NOT NULL DEFAULT now(),
  updated_at         timestamptz(3) NOT NULL DEFAULT now(),
  CHECK (default_split_mode = 'equal' OR default_split_bps IS NOT NULL)
);

CREATE TABLE users (
  id                  uuid PRIMARY KEY DEFAULT uuidv7(),
  username            citext NOT NULL UNIQUE CHECK (username ~ '^[A-Za-z0-9._-]{2,32}$'),
  display_name        text NOT NULL CHECK (length(trim(display_name)) > 0),
  role                text NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'member')),
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  is_voting_member    boolean NOT NULL DEFAULT true,
  password_hash       text NOT NULL CHECK (password_hash LIKE '$argon2id$%'),
  password_changed_at timestamptz(3) NOT NULL DEFAULT now(),
  totp_secret_enc     bytea,
  totp_enabled_at     timestamptz(3),
  failed_logins       integer NOT NULL DEFAULT 0 CHECK (failed_logins >= 0),
  locked_until        timestamptz(3),
  last_login_at       timestamptz(3),
  created_at          timestamptz(3) NOT NULL DEFAULT now(),
  created_by          uuid REFERENCES users (id) ON DELETE RESTRICT,
  updated_at          timestamptz(3) NOT NULL DEFAULT now(),
  updated_by          uuid REFERENCES users (id) ON DELETE RESTRICT,
  CHECK (totp_enabled_at IS NULL OR totp_secret_enc IS NOT NULL)
);

-- People are disabled, never deleted (their names stay attached to history).
CREATE FUNCTION users_block_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'users cannot be deleted; disable the account instead'
    USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER users_no_delete BEFORE DELETE ON users FOR EACH ROW EXECUTE FUNCTION users_block_delete();

CREATE TABLE sessions (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  token_hash   bytea NOT NULL UNIQUE CHECK (length(token_hash) = 32),
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at   timestamptz(3) NOT NULL DEFAULT now(),
  last_seen_at timestamptz(3) NOT NULL DEFAULT now(),
  expires_at   timestamptz(3) NOT NULL,
  revoked_at   timestamptz(3),
  mfa_passed   boolean NOT NULL DEFAULT false,
  ip           inet,
  user_agent   text
);
CREATE INDEX sessions_user_idx ON sessions (user_id) WHERE revoked_at IS NULL;

CREATE TABLE totp_recovery_codes (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  code_hash  text NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  used_at    timestamptz(3)
);
CREATE INDEX totp_recovery_codes_user_idx ON totp_recovery_codes (user_id) WHERE used_at IS NULL;

GRANT SELECT, INSERT, UPDATE ON household, users, totp_recovery_codes TO hha_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON sessions TO hha_app;
