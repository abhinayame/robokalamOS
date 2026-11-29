-- Phase 28: the teacher's demo desk, weekly owner summary and teacher digests. Additive.
ALTER TABLE organizations
  ADD COLUMN demo_share_phone_with_host BOOLEAN NOT NULL DEFAULT FALSE,   -- show parents' phone numbers to the trainer who runs the session
  ADD COLUMN demo_weekly_summary        BOOLEAN NOT NULL DEFAULT TRUE,    -- Monday summary to the team inboxes
  ADD COLUMN demo_host_digest           BOOLEAN NOT NULL DEFAULT TRUE;    -- evening e-mail to each trainer about tomorrow's demo sessions
