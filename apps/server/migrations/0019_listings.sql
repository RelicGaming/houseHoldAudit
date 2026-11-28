-- 0019: houses the household is thinking of buying. Ruled out rather than deleted.

CREATE TABLE listings (
  id            uuid PRIMARY KEY DEFAULT uuidv7(),
  url           text NOT NULL DEFAULT '' CHECK (url = '' OR url ~ '^https?://'),
  address       text NOT NULL CHECK (length(trim(address)) > 0),
  price_text    text NOT NULL DEFAULT '',
  -- The figure repayments are worked out from.
  price_cents   bigint CHECK (price_cents >= 0),
  bedrooms      integer CHECK (bedrooms >= 0),
  bathrooms     integer CHECK (bathrooms >= 0),
  car_spaces    integer CHECK (car_spaces >= 0),
  land_size_m2  integer CHECK (land_size_m2 >= 0),
  property_type text NOT NULL DEFAULT '',
  description   text NOT NULL DEFAULT '',
  features      text[] NOT NULL DEFAULT '{}',
  -- Links to the photos where the listing keeps them; nothing is copied.
  photos        text[] NOT NULL DEFAULT '{}',
  agent         text NOT NULL DEFAULT '',
  inspections   text NOT NULL DEFAULT '',
  status        text NOT NULL DEFAULT 'considering'
                  CHECK (status IN ('considering', 'shortlisted', 'ruled_out', 'bought')),
  created_at    timestamptz(3) NOT NULL DEFAULT now(),
  created_by    uuid REFERENCES users (id) ON DELETE RESTRICT,
  updated_at    timestamptz(3) NOT NULL DEFAULT now(),
  updated_by    uuid REFERENCES users (id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX listings_url_idx ON listings (url) WHERE url <> '';

GRANT SELECT, INSERT, UPDATE ON listings TO hha_app;
