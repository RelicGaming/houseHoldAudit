-- 0013: a project's checklist (Data Model: project_tasks). Removing a task marks it.

CREATE TABLE project_tasks (
  id                   uuid PRIMARY KEY DEFAULT uuidv7(),
  project_id           uuid NOT NULL REFERENCES projects (id) ON DELETE RESTRICT,
  position             integer NOT NULL,
  title                text NOT NULL CHECK (length(trim(title)) > 0),
  details              text NOT NULL DEFAULT '',
  assignee_user_id     uuid REFERENCES users (id) ON DELETE RESTRICT,
  due_date             date,
  estimated_cost_cents bigint CHECK (estimated_cost_cents >= 0),
  done_at              timestamptz(3),
  done_by              uuid REFERENCES users (id) ON DELETE RESTRICT,
  removed_at           timestamptz(3),
  created_at           timestamptz(3) NOT NULL DEFAULT now(),
  created_by           uuid REFERENCES users (id) ON DELETE RESTRICT,
  updated_at           timestamptz(3) NOT NULL DEFAULT now(),
  updated_by           uuid REFERENCES users (id) ON DELETE RESTRICT,
  CHECK ((done_at IS NULL) = (done_by IS NULL))
);
CREATE INDEX project_tasks_project_idx ON project_tasks (project_id, position);

GRANT SELECT, INSERT, UPDATE ON project_tasks TO hha_app;
