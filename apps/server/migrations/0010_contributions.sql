-- 0010: what each member paid, put in and should carry (Data Model: v_member_contributions).
-- A reversal is read as the opposite of the entry it undoes.

CREATE VIEW v_member_contributions AS
  -- From someone's own pocket: costs they paid (less refunds to them), or income they put in.
  SELECT f.paid_by_user_id AS user_id,
         f.entry_date,
         CASE WHEN o.kind = 'income' THEN 0 ELSE -f.amount_cents END AS paid_cents,
         CASE WHEN o.kind = 'income' THEN f.amount_cents ELSE 0 END AS put_in_cents,
         0::bigint AS share_cents
    FROM financial_entries f
    JOIN financial_entries o ON o.id = coalesce(f.reverses_entry_id, f.id)
   WHERE f.paid_by_user_id IS NOT NULL AND o.kind <> 'adjustment'
  UNION ALL
  -- Their share of each cost, whoever paid it: money out adds to it, money back takes it off.
  SELECT s.user_id,
         f.entry_date,
         0,
         0,
         CASE WHEN f.amount_cents < 0 THEN s.share_cents ELSE -s.share_cents END
    FROM entry_splits s
    JOIN financial_entries f ON f.id = s.entry_id
  UNION ALL
  -- Deposits into the offset and repayments made straight from their own money.
  SELECT m.paid_by_user_id,
         m.entry_date,
         0,
         CASE WHEN o.kind = 'offset_deposit' THEN m.amount_cents ELSE -m.amount_cents END,
         0
    FROM mortgage_offset_entries m
    JOIN mortgage_offset_entries o ON o.id = coalesce(m.reverses_entry_id, m.id)
   WHERE m.paid_by_user_id IS NOT NULL
     AND o.kind IN ('offset_deposit', 'repayment', 'extra_repayment');

GRANT SELECT ON v_member_contributions TO hha_app;
