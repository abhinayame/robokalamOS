-- Security hardening: refresh-token reuse detection.
-- Each session remembers the refresh token it replaced last and when. If that old token is presented again after a short grace period
-- (two browser tabs refreshing at the same moment), someone else holds a copy: the whole session is signed out.
-- Adds nullable columns and an index only. Nothing existing is changed or removed.
ALTER TABLE auth_sessions ADD COLUMN prev_refresh_hash VARCHAR(64) NULL, ADD COLUMN rotated_at DATETIME(3) NULL;
CREATE INDEX idx_auth_sessions_prev_refresh ON auth_sessions (prev_refresh_hash);
