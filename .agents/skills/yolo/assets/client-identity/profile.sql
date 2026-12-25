-- Existing app databases only; confirm profile is absent with PRAGMA table_info(app_session).
-- Apply once before enabling CLIENT_PROFILE_ENABLED; preserve all existing session rows.
ALTER TABLE app_session ADD COLUMN profile TEXT;
