-- Phase 29: tap-to-confirm, booking inside WhatsApp, AI counsellor, enrolment nudge. Additive.
ALTER TABLE demo_bookings
  ADD COLUMN confirmed_at DATETIME(3) NULL,               -- the family said they are coming (WhatsApp button or booking page)
  ADD COLUMN confirm_via  VARCHAR(16) NULL;               -- whatsapp | page | staff

ALTER TABLE organizations
  ADD COLUMN demo_wa_bot      BOOLEAN NOT NULL DEFAULT FALSE,   -- parents can book a session inside WhatsApp (Meta Cloud API only)
  ADD COLUMN demo_ai_replies  BOOLEAN NOT NULL DEFAULT FALSE,   -- AI answers parents' WhatsApp questions from demo_ai_facts
  ADD COLUMN demo_ai_facts    TEXT NULL;                        -- what the AI may say: fees, timings, address, courses, policies

-- One short-lived conversation per phone while a parent books inside WhatsApp.
CREATE TABLE wa_chat_sessions (
  phone       VARCHAR(20) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  step        VARCHAR(16) NOT NULL,                        -- child | grade
  data        TEXT NOT NULL,                               -- JSON: slot_id, child_name
  updated_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_wa_chat_org (org_id)
);

ALTER TABLE reminder_rules DROP CONSTRAINT chk_rules_kind;
ALTER TABLE reminder_rules ADD CONSTRAINT chk_rules_kind CHECK (kind IN ('fee_due','fee_overdue','class_upcoming','absence','demo_upcoming','demo_booked','demo_followup','demo_no_show','demo_unpaid','enquiry_nurture','demo_feedback','demo_enrol_pending'));
