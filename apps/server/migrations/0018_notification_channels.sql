-- 0018: pushing notifications to ntfy and Home Assistant, and each person's choices.

ALTER TABLE notifications ADD COLUMN in_app boolean NOT NULL DEFAULT true;

CREATE TABLE notification_channels (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  type       text NOT NULL CHECK (type IN ('ntfy', 'home_assistant')),
  name       text NOT NULL CHECK (length(trim(name)) > 0),
  -- Encrypted JSON: the server address and the topic, token or webhook id.
  config_enc bytea NOT NULL,
  user_id    uuid REFERENCES users (id) ON DELETE RESTRICT, -- null = the whole household
  enabled    boolean NOT NULL DEFAULT true,
  removed_at timestamptz(3),
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  created_by uuid REFERENCES users (id) ON DELETE RESTRICT,
  updated_at timestamptz(3) NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES users (id) ON DELETE RESTRICT
);

CREATE TABLE notification_prefs (
  user_id        uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  event          text NOT NULL,
  in_app         boolean NOT NULL,
  ntfy           boolean NOT NULL,
  home_assistant boolean NOT NULL,
  PRIMARY KEY (user_id, event)
);

-- What is still to be sent, and what happened.
CREATE TABLE notification_deliveries (
  id              uuid PRIMARY KEY DEFAULT uuidv7(),
  notification_id uuid NOT NULL REFERENCES notifications (id) ON DELETE RESTRICT,
  channel_id      uuid NOT NULL REFERENCES notification_channels (id) ON DELETE RESTRICT,
  -- A household channel gets each thing once, however many people it concerns.
  dedupe_key      text NOT NULL,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  attempts        integer NOT NULL DEFAULT 0,
  last_error      text,
  next_attempt_at timestamptz(3) NOT NULL DEFAULT now(),
  sent_at         timestamptz(3),
  UNIQUE (channel_id, dedupe_key)
);

CREATE INDEX notification_deliveries_due_idx ON notification_deliveries (next_attempt_at)
  WHERE status = 'pending';

GRANT SELECT, INSERT, UPDATE ON notification_channels, notification_prefs TO hha_app;
GRANT SELECT, INSERT ON notification_deliveries TO hha_app;
GRANT UPDATE (status, attempts, last_error, next_attempt_at, sent_at)
  ON notification_deliveries TO hha_app;
