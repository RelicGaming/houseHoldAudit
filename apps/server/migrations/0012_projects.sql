-- 0012: household projects and purchases (Data Model: projects).

CREATE TABLE projects (
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  title                text NOT NULL CHECK (length(trim(title)) > 0),
  category_id          uuid REFERENCES categories (id) ON DELETE RESTRICT,
  status               text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'open', 'approved',
                         'rejected', 'in_progress', 'completed', 'archived')),
  description_md       text NOT NULL DEFAULT '',
  estimated_cost_cents bigint CHECK (estimated_cost_cents >= 0),
  target_start         date,
  target_end           date,
  priority             text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high')),
  owner_user_id        uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT, -- who drives it
  voting_round         integer NOT NULL DEFAULT 0 CHECK (voting_round >= 0), -- 0 = never opened
  vote_opened_at       timestamptz(3),
  vote_closes_at       timestamptz(3),
  voted_estimate_cents bigint, -- the estimate people were asked about in this round
  decided_at           timestamptz(3),
  archived_at          timestamptz(3),
  created_at           timestamptz(3) NOT NULL DEFAULT now(),
  created_by           uuid REFERENCES users (id) ON DELETE RESTRICT,
  updated_at           timestamptz(3) NOT NULL DEFAULT now(),
  updated_by           uuid REFERENCES users (id) ON DELETE RESTRICT,
  CHECK (target_end >= target_start)
);

-- Archived, never deleted.
GRANT SELECT, INSERT, UPDATE ON projects TO hha_app;
