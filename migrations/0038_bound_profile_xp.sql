DROP TRIGGER sessions_credit_keyed_xp;

CREATE TRIGGER sessions_credit_keyed_xp
AFTER INSERT ON sessions
WHEN NEW.client_session_id IS NOT NULL
BEGIN
  -- Keep this ceiling in sync with MAX_PROFILE_XP in shared/session.ts.
  UPDATE profile
  SET xp = MIN(1000000000000, MIN(xp, 1000000000000) + NEW.xp),
    updated_at = MAX(updated_at, NEW.ended_at)
  WHERE id = NEW.profile_id;
END;
