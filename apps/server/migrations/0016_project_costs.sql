-- 0016: which project an expense was for (Data Model: financial_entries.project_id).

ALTER TABLE financial_entries
  ADD COLUMN project_id uuid REFERENCES projects (id) ON DELETE RESTRICT;
CREATE INDEX financial_entries_project_idx ON financial_entries (project_id)
  WHERE project_id IS NOT NULL;
-- A description of the entry, not its money, so it may be changed.
GRANT UPDATE (project_id) ON financial_entries TO hha_app;

-- Actual cost: spending less money back. A reversal counts against whatever its original is
-- linked to now, so reversed money never counts.
CREATE VIEW v_project_actual_cost AS
  SELECT o.project_id, (-sum(f.amount_cents))::bigint AS actual_cents
    FROM financial_entries f
    JOIN financial_entries o ON o.id = coalesce(f.reverses_entry_id, f.id)
   WHERE o.project_id IS NOT NULL
   GROUP BY o.project_id;
GRANT SELECT ON v_project_actual_cost TO hha_app;
