-- Sales hub: a reminder to the counsellor shortly before each follow-up call is due, and the organisation's choice of how early.
-- Adds columns only; existing follow-ups and settings are unchanged (reminders start with calls due after this migration runs).

ALTER TABLE follow_ups ADD COLUMN reminded_at DATETIME(3) NULL;
UPDATE follow_ups SET reminded_at = NOW(3) WHERE status = 'open' AND due_at <= NOW(3);   -- do not send a burst for calls already overdue

ALTER TABLE organizations
  ADD COLUMN call_remind_on TINYINT(1) NOT NULL DEFAULT 1,
  ADD COLUMN call_remind_minutes SMALLINT NOT NULL DEFAULT 15;
