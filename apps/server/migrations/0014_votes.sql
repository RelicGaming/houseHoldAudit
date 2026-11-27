-- 0014: votes on projects (Data Model: votes). One current vote per person per round.

CREATE TABLE votes (
  id           uuid PRIMARY KEY DEFAULT uuidv7(),
  project_id   uuid NOT NULL REFERENCES projects (id) ON DELETE RESTRICT,
  voting_round integer NOT NULL CHECK (voting_round > 0),
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  choice       text NOT NULL
                 CHECK (choice IN ('approve', 'approve_with_conditions', 'hold', 'abstain')),
  rationale    text,
  cast_at      timestamptz(3) NOT NULL DEFAULT now(),
  updated_at   timestamptz(3) NOT NULL DEFAULT now(),
  UNIQUE (project_id, voting_round, user_id),
  -- Saying "only if" or "not yet" needs a reason.
  CHECK (choice NOT IN ('approve_with_conditions', 'hold')
         OR length(trim(coalesce(rationale, ''))) > 0)
);

CREATE TRIGGER votes_no_delete BEFORE DELETE ON votes
  FOR EACH ROW EXECUTE FUNCTION ledger_block_mutation();
CREATE TRIGGER votes_no_truncate BEFORE TRUNCATE ON votes
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_block_mutation();

-- Earlier rounds, and decided ones, are history.
CREATE FUNCTION votes_only_open_round() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM projects WHERE id = NEW.project_id AND status = 'open'
                   AND voting_round = NEW.voting_round) THEN
    RAISE EXCEPTION 'a vote can only be cast or changed in the open round'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER votes_only_open_round BEFORE INSERT OR UPDATE ON votes
  FOR EACH ROW EXECUTE FUNCTION votes_only_open_round();

GRANT SELECT, INSERT ON votes TO hha_app;
GRANT UPDATE (choice, rationale, updated_at) ON votes TO hha_app;
