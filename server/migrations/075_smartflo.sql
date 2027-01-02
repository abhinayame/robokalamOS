-- Tata Tele Business Smartflo as a second cloud-calling provider, next to Exotel.
-- Existing Exotel settings and calls are unchanged: the provider column already defaults to 'exotel'.

ALTER TABLE call_settings DROP CONSTRAINT chk_call_provider,
  ADD CONSTRAINT chk_call_provider CHECK (provider IN ('exotel','smartflo'));

-- Smartflo may send the hangup webhook before the recording is ready; the OS then looks it up in the call records a few times.
ALTER TABLE calls ADD COLUMN recording_checks TINYINT NOT NULL DEFAULT 0 AFTER recording_url;
