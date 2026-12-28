-- Recovery-code attempts get their own backoff so PIN failures (which anyone can trigger
-- via /api/profiles) cannot lock the admin out of recovery.
ALTER TABLE profile ADD COLUMN recovery_failures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE profile ADD COLUMN recovery_locked_until INTEGER;
