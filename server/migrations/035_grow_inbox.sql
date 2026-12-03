-- Phase 33: WhatsApp forms, payment receipts on WhatsApp, inbox SLA + counsellor scorecard, drip sequences, AI help in the inbox.

-- Inbox: response-time target, AI intent per chat
ALTER TABLE organizations
  ADD COLUMN inbox_sla_minutes SMALLINT NOT NULL DEFAULT 15,
  ADD COLUMN inbox_ai_intent BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE wa_contacts
  ADD COLUMN sla_alerted_id BIGINT NULL,                 -- the waiting message an SLA alert was sent for (one alert per message)
  ADD COLUMN intent VARCHAR(20) NULL,
  ADD COLUMN intent_at DATETIME(3) NULL;

CREATE TABLE wa_sla_breaches (
  id          BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  phone       VARCHAR(40) NOT NULL,
  message_id  BIGINT NOT NULL,
  assigned_to VARCHAR(36) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_sla_msg (org_id, message_id),
  KEY idx_sla_org (org_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Drip sequences: a few approved templates sent days apart to each lead, stopping when they book, reply or enrol
CREATE TABLE wa_sequences (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  name          VARCHAR(120) NOT NULL,
  trigger_type  VARCHAR(20) NOT NULL,                   -- new_enquiry | demo_no_show | demo_attended | manual
  steps         JSON NOT NULL,                          -- [{day, hour, template_id, variables}]
  stop_on_reply BOOLEAN NOT NULL DEFAULT TRUE,
  active        BOOLEAN NOT NULL DEFAULT FALSE,
  activated_at  DATETIME(3) NULL,
  created_by    VARCHAR(36) NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_seq_org (org_id, active),
  CONSTRAINT chk_seq_trigger CHECK (trigger_type IN ('new_enquiry','demo_no_show','demo_attended','manual'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE wa_sequence_runs (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  sequence_id  VARCHAR(36) NOT NULL,
  learner_id   VARCHAR(36) NOT NULL,
  phone        VARCHAR(40) NULL,
  step_index   SMALLINT NOT NULL DEFAULT 0,
  sent         SMALLINT NOT NULL DEFAULT 0,
  next_at      DATETIME(3) NULL,
  status       VARCHAR(10) NOT NULL DEFAULT 'active',   -- active | done | stopped
  stop_reason  VARCHAR(20) NULL,                        -- booked | replied | enrolled | closed | opted_out | no_phone | failed | manual
  started_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_sent_at DATETIME(3) NULL,
  UNIQUE KEY uq_seq_learner (sequence_id, learner_id),
  KEY idx_seq_due (status, next_at),
  KEY idx_seq_runs_org (org_id, sequence_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Payment receipts on WhatsApp: a new reminder kind
ALTER TABLE reminder_rules DROP CONSTRAINT chk_rules_kind;
ALTER TABLE reminder_rules ADD CONSTRAINT chk_rules_kind CHECK (kind IN ('fee_due','fee_overdue','class_upcoming','absence','demo_upcoming','demo_booked','demo_followup','demo_no_show','demo_unpaid','enquiry_nurture','demo_feedback','demo_enrol_pending',
  'course_renewal','weekly_progress','demo_review_ask','reengage_enquired','reengage_no_show','reengage_attended','reengage_alumni','fee_paid'));
