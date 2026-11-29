-- Phase 26: turning workshops into enrolments, and measuring what works. Additive; everything is off until staff set it up.
--  • online enrolment: a course can have a fee plan for online enrolment; the parent picks a batch and pays the first
--    instalment (the demo fee is taken off while the credit window is open); payment = seat + fee + converted lead
--  • ad conversions sent from the server (no personal data) + monthly ad spend for a cost-per-enrolment report
--  • parent feedback (0-10) with a Google review link for happy families and a same-day alert for unhappy ones
--  • partner schools: their own link, QR code, optional promo, and a read-only report for the school

CREATE TABLE course_enrol_plans (
  org_id       VARCHAR(36) NOT NULL,
  course_id    VARCHAR(36) NOT NULL,
  fee_plan_id  VARCHAR(36) NOT NULL,
  enabled      BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by   VARCHAR(36) NULL,
  updated_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (org_id, course_id),
  CONSTRAINT fk_cep_course FOREIGN KEY (course_id, org_id) REFERENCES courses (id, org_id),
  CONSTRAINT fk_cep_plan FOREIGN KEY (fee_plan_id, org_id) REFERENCES fee_plans (id, org_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE demo_enrolments (
  id                VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id            VARCHAR(36) NOT NULL,
  learner_id        VARCHAR(36) NOT NULL,
  booking_id        VARCHAR(36) NULL,
  batch_id          VARCHAR(36) NOT NULL,
  fee_plan_id       VARCHAR(36) NOT NULL,
  first_paise       INT NOT NULL,                     -- first instalment of the plan
  credit_paise      INT NOT NULL DEFAULT 0,           -- demo fee taken off (credit window open)
  amount_paise      INT NOT NULL,                     -- what the parent pays now
  status            VARCHAR(10) NOT NULL DEFAULT 'pending',   -- pending | enrolled | failed | expired | cancelled
  failure_reason    VARCHAR(200) NULL,
  provider_link_id  VARCHAR(80) NULL,
  pay_url           VARCHAR(300) NULL,
  payment_id        VARCHAR(36) NULL,
  created_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  paid_at           DATETIME(3) NULL,
  KEY idx_enr_learner (learner_id, status),
  KEY idx_enr_link (provider_link_id),
  KEY idx_enr_org (org_id, created_at),
  CONSTRAINT fk_enr_learner FOREIGN KEY (learner_id, org_id) REFERENCES learners (id, org_id),
  CONSTRAINT chk_enr_status CHECK (status IN ('pending','enrolled','failed','expired','cancelled'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE ad_events (
  id          BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  event_id    VARCHAR(80) NOT NULL,                   -- dedupe key, also sent to Meta/GA4
  name        VARCHAR(30) NOT NULL,                   -- lead | booked | paid | enrolled
  value_paise INT NOT NULL DEFAULT 0,
  learner_id  VARCHAR(36) NULL,
  ad_ids      JSON NULL,                              -- fbp, fbc, gclid, ga client id, user agent, page url (no contact details)
  status      VARCHAR(8) NOT NULL DEFAULT 'pending',  -- pending | sent | failed
  attempts    TINYINT NOT NULL DEFAULT 0,
  last_error  VARCHAR(300) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  sent_at     DATETIME(3) NULL,
  UNIQUE KEY uq_ad_event (event_id),
  KEY idx_ad_pending (status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE demo_ad_spend (
  org_id       VARCHAR(36) NOT NULL,
  month        CHAR(7) NOT NULL,                      -- 2026-11
  channel      VARCHAR(40) NOT NULL,                  -- instagram, google, facebook, school, referral, ...
  amount_paise INT NOT NULL,
  PRIMARY KEY (org_id, month, channel),
  CONSTRAINT chk_spend CHECK (amount_paise >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE demo_partners (
  id             VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id         VARCHAR(36) NOT NULL,
  name           VARCHAR(120) NOT NULL,
  code           VARCHAR(24) NOT NULL,
  contact_name   VARCHAR(120) NULL,
  contact_phone  VARCHAR(20) NULL,
  contact_email  VARCHAR(160) NULL,
  promo_id       VARCHAR(36) NULL,                    -- applied automatically for families who come through the school's link
  active         BOOLEAN NOT NULL DEFAULT TRUE,
  created_by     VARCHAR(36) NULL,
  created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_partner_code (org_id, code),
  CONSTRAINT fk_partner_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE demo_bookings
  ADD COLUMN ad_ids           JSON NULL,
  ADD COLUMN partner_id       VARCHAR(36) NULL,
  ADD COLUMN feedback_score   TINYINT NULL,
  ADD COLUMN feedback_comment VARCHAR(500) NULL,
  ADD COLUMN feedback_at      DATETIME(3) NULL,
  ADD KEY idx_demo_partner (partner_id),
  ADD CONSTRAINT chk_demo_feedback CHECK (feedback_score IS NULL OR feedback_score BETWEEN 0 AND 10);

ALTER TABLE crm_leads
  ADD COLUMN ad_ids     JSON NULL,
  ADD COLUMN partner_id VARCHAR(36) NULL,
  ADD KEY idx_leads_partner (partner_id);

ALTER TABLE organizations ADD COLUMN google_review_url VARCHAR(300) NULL;

ALTER TABLE reminder_rules DROP CONSTRAINT chk_rules_kind;
ALTER TABLE reminder_rules ADD CONSTRAINT chk_rules_kind CHECK (kind IN ('fee_due','fee_overdue','class_upcoming','absence','demo_upcoming','demo_booked','demo_followup','demo_no_show','demo_unpaid','enquiry_nurture','demo_feedback'));
