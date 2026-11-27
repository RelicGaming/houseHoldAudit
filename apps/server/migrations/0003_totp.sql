-- 0003: remember the last one-time code step used, so a code cannot be replayed.
ALTER TABLE users ADD COLUMN totp_last_step bigint;
