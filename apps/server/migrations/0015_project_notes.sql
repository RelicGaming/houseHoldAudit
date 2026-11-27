-- 0015: notes on projects and tasks, where all four kinds are used (Data Model: notes).

ALTER TABLE notes
  ADD COLUMN project_id      uuid REFERENCES projects (id) ON DELETE RESTRICT,
  ADD COLUMN project_task_id uuid REFERENCES project_tasks (id) ON DELETE RESTRICT;

-- Replace "exactly one of entry or bill" with exactly one of the four.
DO $$
DECLARE
  old_check text;
BEGIN
  SELECT conname INTO STRICT old_check FROM pg_constraint
   WHERE conrelid = 'notes'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%num_nonnulls%';
  EXECUTE format('ALTER TABLE notes DROP CONSTRAINT %I', old_check);
END $$;

ALTER TABLE notes
  ADD CONSTRAINT notes_one_target
    CHECK (num_nonnulls(financial_entry_id, bill_id, project_id, project_task_id) = 1),
  ADD CONSTRAINT notes_kind_fits_target
    CHECK (kind IN ('comment', 'question') OR project_id IS NOT NULL
           OR project_task_id IS NOT NULL);

CREATE INDEX notes_project_idx ON notes (project_id) WHERE project_id IS NOT NULL;
CREATE INDEX notes_task_idx ON notes (project_task_id) WHERE project_task_id IS NOT NULL;
