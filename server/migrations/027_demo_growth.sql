-- Phase 25: growth features on top of the Phase 24 demo funnel. Everything is additive and off until staff use it.
--  • promo codes and a waitlist for full slots
--  • referrals (a parent's invite link; optional friend discount and referrer reward, both 0 = off)
--  • the post-workshop course plan (trainer notes, recommended course, the batch the family asks for, a fee-credit window)
--  • the "my child's robot" share page (robot photo, parent opt-in) and an optional completion certificate
--  • the counsellor call queue uses the existing CRM tables

ALTER TABLE organizations
  ADD COLUMN demo_credit_days         SMALLINT NOT NULL DEFAULT 7,    -- "enrol within N days and the demo fee is adjusted"; 0 = do not mention
  ADD COLUMN demo_referral_discount   INT NOT NULL DEFAULT 0,         -- paise off a paid seat for a friend who books with an invite link
  ADD COLUMN demo_referral_reward     INT NOT NULL DEFAULT 0,         -- paise of course-fee credit for the referrer when the friend enrols (given by staff)
  ADD COLUMN demo_certificate_design_id VARCHAR(36) NULL,             -- issue this certificate design when a child is marked attended
  ADD CONSTRAINT chk_org_demo_credit CHECK (demo_credit_days BETWEEN 0 AND 90),
  ADD CONSTRAINT chk_org_demo_ref CHECK (demo_referral_discount BETWEEN 0 AND 10000000 AND demo_referral_reward BETWEEN 0 AND 10000000);

CREATE TABLE demo_promos (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  code         VARCHAR(30) NOT NULL,
  kind         VARCHAR(8) NOT NULL,                 -- percent | flat | free
  value        INT NOT NULL DEFAULT 0,              -- percent (1-100) or paise
  max_uses     INT NULL,
  used_count   INT NOT NULL DEFAULT 0,
  valid_until  DATETIME(3) NULL,
  note         VARCHAR(200) NULL,
  active       BOOLEAN NOT NULL DEFAULT TRUE,
  created_by   VARCHAR(36) NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_demo_promo_code (org_id, code),
  CONSTRAINT fk_demo_promo_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_demo_promo_kind CHECK (kind IN ('percent','flat','free')),
  CONSTRAINT chk_demo_promo_value CHECK ((kind = 'percent' AND value BETWEEN 1 AND 100) OR (kind = 'flat' AND value > 0) OR (kind = 'free' AND value = 0)),
  CONSTRAINT chk_demo_promo_uses CHECK (max_uses IS NULL OR max_uses > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE demo_waitlist (
  id               VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id           VARCHAR(36) NOT NULL,
  slot_id          VARCHAR(36) NOT NULL,
  learner_id       VARCHAR(36) NOT NULL,
  status           VARCHAR(10) NOT NULL DEFAULT 'waiting',   -- waiting | offered | booked | expired | removed
  offered_at       DATETIME(3) NULL,
  offer_expires_at DATETIME(3) NULL,
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_demo_wait (slot_id, learner_id),
  KEY idx_demo_wait_slot (slot_id, status, created_at),
  CONSTRAINT fk_demo_wait_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_demo_wait_slot FOREIGN KEY (slot_id) REFERENCES demo_slots(id),
  CONSTRAINT fk_demo_wait_learner FOREIGN KEY (learner_id, org_id) REFERENCES learners (id, org_id),
  CONSTRAINT chk_demo_wait_status CHECK (status IN ('waiting','offered','booked','expired','removed'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE demo_referrers (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  learner_id  VARCHAR(36) NOT NULL,
  code        VARCHAR(16) NOT NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_demo_ref_learner (learner_id),
  UNIQUE KEY uq_demo_ref_code (org_id, code),
  CONSTRAINT fk_demo_ref_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_demo_ref_learner FOREIGN KEY (learner_id, org_id) REFERENCES learners (id, org_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE crm_leads
  ADD COLUMN referred_by_learner_id   VARCHAR(36) NULL,              -- the child whose parent's invite link brought this family
  ADD COLUMN referral_reward_given_at DATETIME(3) NULL,
  ADD KEY idx_leads_referrer (referred_by_learner_id);

ALTER TABLE demo_bookings
  ADD COLUMN list_price_paise      INT NULL,                         -- slot price before a promo / referral discount
  ADD COLUMN promo_id              VARCHAR(36) NULL,
  ADD COLUMN discount_paise        INT NOT NULL DEFAULT 0,
  ADD COLUMN trainer_interests     VARCHAR(100) NULL,                -- comma list: robotics, coding, ai, electronics, design
  ADD COLUMN trainer_note          VARCHAR(500) NULL,
  ADD COLUMN recommended_course_id VARCHAR(36) NULL,
  ADD COLUMN requested_batch_id    VARCHAR(36) NULL,
  ADD COLUMN robot_photo_id        VARCHAR(36) NULL,                 -- files.id of the robot photo (no faces)
  ADD COLUMN share_enabled         BOOLEAN NOT NULL DEFAULT FALSE,   -- the parent switched the public robot page on
  ADD COLUMN certificate_id        VARCHAR(36) NULL;

ALTER TABLE files DROP CONSTRAINT chk_files_owner, ADD CONSTRAINT chk_files_owner CHECK (owner_type IS NULL OR owner_type IN ('material','assignment','submission','branding','portfolio','lms_lesson','lms_submission','demo_photo'));
