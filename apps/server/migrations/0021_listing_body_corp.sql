-- Body corporate (strata) fees on a listing: the amount, how often it is charged, and the
-- page's own words about it. No amount means none is known.
ALTER TABLE listings
  ADD COLUMN body_corp_cents bigint CHECK (body_corp_cents >= 0),
  ADD COLUMN body_corp_period text NOT NULL DEFAULT 'quarterly'
    CHECK (body_corp_period IN
      ('weekly', 'fortnightly', 'monthly', 'quarterly', 'half_yearly', 'yearly')),
  ADD COLUMN body_corp_text text NOT NULL DEFAULT '';
