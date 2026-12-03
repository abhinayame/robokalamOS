-- Phase 34: landing pages, referral and review automations, campaign attribution.

-- Landing pages built from blocks (hero, text, features, testimonials, FAQ, sessions, enquiry form, call to action).
CREATE TABLE landing_pages (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  slug          VARCHAR(60) NOT NULL,
  title         VARCHAR(120) NOT NULL,
  description   VARCHAR(300) NULL,                       -- shown in the WhatsApp / social preview
  image_url     VARCHAR(500) NULL,                       -- preview image
  accent        VARCHAR(7) NULL,                         -- #rrggbb, else the school's brand colour
  blocks        JSON NOT NULL,
  status        VARCHAR(10) NOT NULL DEFAULT 'draft',    -- draft | published
  views         INT NOT NULL DEFAULT 0,
  published_at  DATETIME(3) NULL,
  created_by    VARCHAR(36) NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_landing_slug (org_id, slug),
  CONSTRAINT chk_landing_status CHECK (status IN ('draft','published'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Daily views per page (one row per page per day), for the page's chart and conversion rate.
CREATE TABLE landing_page_days (
  page_id  VARCHAR(36) NOT NULL,
  day      DATE NOT NULL,
  views    INT NOT NULL DEFAULT 0,
  PRIMARY KEY (page_id, day)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Campaign-level ad spend (the Phase 26 table is per channel only).
CREATE TABLE ad_campaign_spend (
  org_id        VARCHAR(36) NOT NULL,
  month         CHAR(7) NOT NULL,
  channel       VARCHAR(40) NOT NULL,
  campaign      VARCHAR(80) NOT NULL,
  amount_paise  BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (org_id, month, channel, campaign)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- What a family gets for a referral, in words (e.g. "₹500 off your next term"), and Google review clicks from current students.
ALTER TABLE organizations ADD COLUMN referral_reward_text VARCHAR(120) NULL;
CREATE TABLE review_clicks (
  id          BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  learner_id  VARCHAR(36) NOT NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_review_clicks (org_id, created_at),
  KEY idx_review_learner (learner_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Three new reminder kinds: invite friends, thank the referrer, ask current families for a Google review.
ALTER TABLE reminder_rules DROP CONSTRAINT chk_rules_kind;
ALTER TABLE reminder_rules ADD CONSTRAINT chk_rules_kind CHECK (kind IN ('fee_due','fee_overdue','class_upcoming','absence','demo_upcoming','demo_booked','demo_followup','demo_no_show','demo_unpaid','enquiry_nurture','demo_feedback','demo_enrol_pending',
  'course_renewal','weekly_progress','demo_review_ask','reengage_enquired','reengage_no_show','reengage_attended','reengage_alumni','fee_paid','referral_invite','referral_reward','student_review_ask'));
