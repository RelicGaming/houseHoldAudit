-- 0002: the hash-chained, append-only audit log (Audit Log Spec §6–§7).
--
-- Guardrails, in layers:
--   1. hha_app may only SELECT and INSERT audit_log, and only SELECT audit_head.
--   2. Triggers reject UPDATE, DELETE and TRUNCATE on both tables, for every role.
--   3. The insert trigger re-checks the chain: gapless seq, prev_hash = head, entry_hash =
--      sha256(canonical), the columns equal the hashed JSON, no backdating.
-- Whoever controls the database server can still bypass all of this; the hash chain plus
-- members' downloaded exports is what detects that.

CREATE TABLE audit_head (
  id          smallint PRIMARY KEY CHECK (id = 1),
  seq         bigint NOT NULL CHECK (seq >= 0),
  entry_hash  char(64) NOT NULL CHECK (entry_hash ~ '^[0-9a-f]{64}$'),
  occurred_at timestamptz(3)
);
INSERT INTO audit_head (id, seq, entry_hash) VALUES (1, 0, repeat('0', 64));

CREATE TABLE audit_log (
  seq            bigint PRIMARY KEY CHECK (seq > 0),
  occurred_at    timestamptz(3) NOT NULL,
  actor_user_id  uuid REFERENCES users (id) ON DELETE RESTRICT,
  actor_username text NOT NULL CHECK (length(actor_username) > 0),
  entity_type    text NOT NULL CHECK (entity_type ~ '^[a-z_]+$'),
  entity_id      text NOT NULL CHECK (length(entity_id) > 0),
  scope_type     text CHECK (scope_type ~ '^[a-z_]+$'),
  scope_id       text,
  action         text NOT NULL CHECK (action ~ '^[a-z_]+\.[a-z_]+$'),
  summary        text NOT NULL,
  diff           jsonb NOT NULL,
  meta           jsonb,
  prev_hash      char(64) NOT NULL CHECK (prev_hash ~ '^[0-9a-f]{64}$'),
  entry_hash     char(64) NOT NULL UNIQUE CHECK (entry_hash ~ '^[0-9a-f]{64}$'),
  canonical      text NOT NULL,
  hash_version   smallint NOT NULL DEFAULT 1 CHECK (hash_version = 1),
  CHECK ((scope_type IS NULL) = (scope_id IS NULL))
);
CREATE INDEX audit_log_entity_idx ON audit_log (entity_type, entity_id, seq);
CREATE INDEX audit_log_scope_idx ON audit_log (scope_type, scope_id, seq) WHERE scope_type IS NOT NULL;
CREATE INDEX audit_log_actor_idx ON audit_log (actor_user_id, seq);
CREATE INDEX audit_log_occurred_idx ON audit_log (occurred_at);
CREATE INDEX audit_log_action_idx ON audit_log (action, seq);

-- 2. Append-only, for everyone (including the owner unless they drop the trigger on purpose).
CREATE FUNCTION audit_block_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only: % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_block_mutation();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION audit_block_mutation();
CREATE TRIGGER audit_head_no_delete BEFORE DELETE ON audit_head
  FOR EACH ROW EXECUTE FUNCTION audit_block_mutation();
CREATE TRIGGER audit_head_no_truncate BEFORE TRUNCATE ON audit_head
  FOR EACH STATEMENT EXECUTE FUNCTION audit_block_mutation();

-- 3. Every insert must extend the chain correctly. SECURITY DEFINER so it can move the head,
--    which hha_app itself cannot update.
CREATE FUNCTION audit_log_check_append() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  head audit_head%ROWTYPE;
  c    jsonb;
  keys text[];
BEGIN
  SELECT * INTO head FROM audit_head WHERE id = 1 FOR UPDATE;

  IF NEW.seq <> head.seq + 1 THEN
    RAISE EXCEPTION 'audit_log: seq % does not follow head %', NEW.seq, head.seq
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.prev_hash <> head.entry_hash THEN
    RAISE EXCEPTION 'audit_log: prev_hash of seq % does not match the head hash', NEW.seq
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.entry_hash <> encode(sha256(convert_to(NEW.canonical, 'UTF8')), 'hex') THEN
    RAISE EXCEPTION 'audit_log: entry_hash of seq % is not sha256(canonical)', NEW.seq
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  c := NEW.canonical::jsonb;
  SELECT array_agg(k ORDER BY k) INTO keys FROM jsonb_object_keys(c) AS k;
  IF keys IS DISTINCT FROM ARRAY['action','actor','diff','entity','meta','occurred_at',
                                 'prev_hash','scope','seq','summary','v'] THEN
    RAISE EXCEPTION 'audit_log: canonical payload of seq % has the wrong fields', NEW.seq
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF (c->>'v')::int IS DISTINCT FROM NEW.hash_version
     OR (c->>'seq')::bigint IS DISTINCT FROM NEW.seq
     OR c->>'prev_hash' IS DISTINCT FROM NEW.prev_hash
     OR c->>'occurred_at' IS DISTINCT FROM
        to_char(NEW.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
     OR c->'actor'->>'id' IS DISTINCT FROM NEW.actor_user_id::text
     OR c->'actor'->>'username' IS DISTINCT FROM NEW.actor_username
     OR c->'entity'->>'type' IS DISTINCT FROM NEW.entity_type
     OR c->'entity'->>'id' IS DISTINCT FROM NEW.entity_id
     OR c->'scope'->>'type' IS DISTINCT FROM NEW.scope_type
     OR c->'scope'->>'id' IS DISTINCT FROM NEW.scope_id
     OR c->>'action' IS DISTINCT FROM NEW.action
     OR c->>'summary' IS DISTINCT FROM NEW.summary
     OR c->'diff' IS DISTINCT FROM NEW.diff
     OR c->'meta' IS DISTINCT FROM COALESCE(NEW.meta, 'null'::jsonb)
  THEN
    RAISE EXCEPTION 'audit_log: columns of seq % do not match its canonical payload', NEW.seq
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF abs(extract(epoch FROM NEW.occurred_at - clock_timestamp())) > 300 THEN
    RAISE EXCEPTION 'audit_log: occurred_at of seq % is more than 5 minutes from now', NEW.seq
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF head.occurred_at IS NOT NULL AND NEW.occurred_at < head.occurred_at THEN
    RAISE EXCEPTION 'audit_log: occurred_at of seq % is earlier than the previous entry', NEW.seq
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  UPDATE audit_head
     SET seq = NEW.seq, entry_hash = NEW.entry_hash, occurred_at = NEW.occurred_at
   WHERE id = 1;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION audit_log_check_append() FROM PUBLIC;

CREATE TRIGGER audit_log_append BEFORE INSERT ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_check_append();

-- 1. Least privilege for the app.
GRANT SELECT, INSERT ON audit_log TO hha_app;
GRANT SELECT ON audit_head TO hha_app;
