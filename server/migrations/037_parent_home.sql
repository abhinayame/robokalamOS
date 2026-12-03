-- Phase 35: parent home (a signed link, no password), leave requests, make-up classes, monthly report cards on WhatsApp, showcase.

CREATE TABLE leave_requests (
  id             VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id         VARCHAR(36) NOT NULL,
  learner_id     VARCHAR(36) NOT NULL,
  parent_id      VARCHAR(36) NULL,
  from_date      DATE NOT NULL,
  to_date        DATE NOT NULL,
  reason         VARCHAR(300) NULL,
  status         VARCHAR(10) NOT NULL DEFAULT 'pending',   -- pending | approved | declined | withdrawn
  decided_by     VARCHAR(36) NULL,
  decided_at     DATETIME(3) NULL,
  decision_note  VARCHAR(300) NULL,
  created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_leave_org (org_id, status, from_date),
  KEY idx_leave_learner (learner_id, from_date),
  CONSTRAINT chk_leave_status CHECK (status IN ('pending','approved','declined','withdrawn')),
  CONSTRAINT chk_leave_dates CHECK (to_date >= from_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A make-up: a missed class made up by sitting in another batch of the same course.
CREATE TABLE makeup_bookings (
  id                 VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id             VARCHAR(36) NOT NULL,
  learner_id         VARCHAR(36) NOT NULL,
  missed_session_id  VARCHAR(36) NULL,
  session_id         VARCHAR(36) NOT NULL,
  status             VARCHAR(10) NOT NULL DEFAULT 'booked',    -- booked | cancelled | attended | missed
  booked_via         VARCHAR(10) NOT NULL DEFAULT 'parent',    -- parent | staff
  created_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_makeup_session (learner_id, session_id),
  KEY idx_makeup_session (session_id, status),
  KEY idx_makeup_org (org_id, created_at),
  CONSTRAINT chk_makeup_status CHECK (status IN ('booked','cancelled','attended','missed'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE organizations
  ADD COLUMN makeup_enabled      BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN makeup_per_month    INT NOT NULL DEFAULT 2,
  ADD COLUMN makeup_window_days  INT NOT NULL DEFAULT 30,
  ADD COLUMN leave_auto_approve  BOOLEAN NOT NULL DEFAULT FALSE;

-- Showcase: the parent agrees per child; staff pick which published portfolio projects to feature.
ALTER TABLE learners ADD COLUMN showcase_consent BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE portfolio_items ADD COLUMN featured_at DATETIME(3) NULL;

ALTER TABLE reminder_rules DROP CONSTRAINT chk_rules_kind;
ALTER TABLE reminder_rules ADD CONSTRAINT chk_rules_kind CHECK (kind IN ('fee_due','fee_overdue','class_upcoming','absence','demo_upcoming','demo_booked','demo_followup','demo_no_show','demo_unpaid','enquiry_nurture','demo_feedback','demo_enrol_pending',
  'course_renewal','weekly_progress','demo_review_ask','reengage_enquired','reengage_no_show','reengage_attended','reengage_alumni','fee_paid','referral_invite','referral_reward','student_review_ask','monthly_report'));
