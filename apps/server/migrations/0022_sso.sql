-- 0022: sign in with an OpenID Connect provider (Authentik, Authelia, Google ...).
-- A person's account is tied to the provider's stable id for them (issuer + subject) once
-- they have linked it while signed in. Nothing is matched on name or email.

CREATE TABLE user_identities (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id       uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  issuer        text NOT NULL,
  subject       text NOT NULL,
  -- What the provider said when it was linked, for the person to recognise it by.
  email         text NOT NULL DEFAULT '',
  linked_at     timestamptz(3) NOT NULL DEFAULT now(),
  last_login_at timestamptz(3),
  UNIQUE (issuer, subject),
  -- One login per provider for each person; unlink it to use another.
  UNIQUE (user_id, issuer)
);

-- Unlinking removes the row; the audit log keeps the record of it.
GRANT SELECT, INSERT, UPDATE, DELETE ON user_identities TO hha_app;

-- A session that began at the provider, which has already asked for whatever checks it wants.
ALTER TABLE sessions ADD COLUMN via_sso boolean NOT NULL DEFAULT false;
