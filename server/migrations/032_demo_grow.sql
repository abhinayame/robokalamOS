-- Phase 30: renewals, weekly progress, win-back, Click-to-WhatsApp ads, holiday camps, kit link, door check-in, reviews, owner report. Additive.
ALTER TABLE courses ADD COLUMN next_course_id VARCHAR(36) NULL;          -- the course a family is offered when this one ends (renewal)

ALTER TABLE organizations
  ADD COLUMN demo_kit_name   VARCHAR(120) NULL,                          -- e.g. "Robokalam Starter Kit"
  ADD COLUMN demo_kit_url    VARCHAR(400) NULL,                          -- shop link (WooCommerce product page)
  ADD COLUMN demo_kit_price  INT NULL,                                   -- paise, shown only
  ADD COLUMN retention_days_before_end SMALLINT NOT NULL DEFAULT 21;     -- renewals: start talking this many days before a batch ends

-- Holiday camps: a demo slot that runs over several days, with a sibling discount.
ALTER TABLE demo_slots
  ADD COLUMN kind VARCHAR(8) NOT NULL DEFAULT 'demo',                    -- demo | camp
  ADD COLUMN camp_days TINYINT NULL,
  ADD COLUMN sibling_discount_paise INT NOT NULL DEFAULT 0;

ALTER TABLE demo_bookings
  ADD COLUMN kit_clicked_at    DATETIME(3) NULL,
  ADD COLUMN review_clicked_at DATETIME(3) NULL,
  ADD COLUMN checked_in_at     DATETIME(3) NULL;

CREATE TABLE demo_camp_days (
  booking_id  VARCHAR(36) NOT NULL,
  day_no      TINYINT NOT NULL,
  present     BOOLEAN NOT NULL,
  marked_by   VARCHAR(36) NULL,
  marked_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (booking_id, day_no)
);

-- Weekly progress: one short highlight per child per week, written by the trainer (optionally polished by AI), sent to parents.
CREATE TABLE learner_highlights (
  id             VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id         VARCHAR(36) NOT NULL,
  learner_id     VARCHAR(36) NOT NULL,
  batch_id       VARCHAR(36) NOT NULL,
  week_start     DATE NOT NULL,
  note           VARCHAR(600) NOT NULL,
  photo_file_id  VARCHAR(36) NULL,
  status         VARCHAR(8) NOT NULL DEFAULT 'draft',                   -- draft | ready (ready = send to parents)
  created_by     VARCHAR(36) NOT NULL,
  created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_highlight_week (learner_id, batch_id, week_start),
  KEY idx_highlight_org (org_id, status, created_at)
);

-- Renewals: a family asked to keep their child's seat in the next course.
CREATE TABLE renewal_requests (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  learner_id  VARCHAR(36) NOT NULL,
  batch_id    VARCHAR(36) NULL,                                        -- the batch they chose, if any
  note        VARCHAR(300) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_renewal_org (org_id, created_at)
);

ALTER TABLE files DROP CONSTRAINT chk_files_owner, ADD CONSTRAINT chk_files_owner CHECK (owner_type IS NULL OR owner_type IN ('material','assignment','submission','branding','portfolio','lms_lesson','lms_submission','demo_photo','highlight'));

ALTER TABLE reminder_rules DROP CONSTRAINT chk_rules_kind;
ALTER TABLE reminder_rules ADD CONSTRAINT chk_rules_kind CHECK (kind IN ('fee_due','fee_overdue','class_upcoming','absence','demo_upcoming','demo_booked','demo_followup','demo_no_show','demo_unpaid','enquiry_nurture','demo_feedback','demo_enrol_pending',
  'course_renewal','weekly_progress','demo_review_ask','reengage_enquired','reengage_no_show','reengage_attended','reengage_alumni'));
