-- 0017: each person's inbox (Data Model: Notifications). Not part of the audit log.

CREATE TABLE notifications (
  id         uuid PRIMARY KEY DEFAULT uuidv7(),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  event      text NOT NULL
               CHECK (event IN ('vote_needed', 'vote_decided', 'bill_due', 'bill_overdue',
                                'note_question', 'note_change_request', 'chain_verify_failed')),
  title      text NOT NULL,
  body       text NOT NULL DEFAULT '',
  link       text NOT NULL,
  -- What this is about, so that nobody is told the same thing twice.
  dedupe_key text NOT NULL,
  created_at timestamptz(3) NOT NULL DEFAULT now(),
  read_at    timestamptz(3),
  UNIQUE (user_id, dedupe_key)
);

CREATE INDEX notifications_inbox_idx ON notifications (user_id, id DESC);

GRANT SELECT, INSERT ON notifications TO hha_app;
GRANT UPDATE (read_at) ON notifications TO hha_app;
