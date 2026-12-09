-- Phase 48: birthday wishes, build-at-home challenges, the online admission form with accepted terms, and the family's language.
-- Adds tables and nullable / defaulted columns only. Nothing existing is changed or removed.

-- The language a family reads their pages and messages in (en, te, hi). NULL = not chosen: the language they chat in on WhatsApp is used.
ALTER TABLE parents ADD COLUMN lang VARCHAR(2) NULL;

-- Settings (off until the school turns them on, so nothing is sent on deploy).
ALTER TABLE organizations
  ADD COLUMN birthday_wishes BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN birthday_xp INT NOT NULL DEFAULT 25,
  ADD COLUMN admission_form_enabled BOOLEAN NOT NULL DEFAULT FALSE;

-- ---------------------------------------------------------------- birthdays
-- One row per child per year: the badge and XP are given once, the message is retried during the day until it is delivered.
CREATE TABLE birthday_wishes (
  learner_id   VARCHAR(36) NOT NULL,
  year         SMALLINT NOT NULL,
  org_id       VARCHAR(36) NOT NULL,
  trainer_user_id VARCHAR(36) NULL,          -- whose name the wish was sent in
  channel      VARCHAR(10) NOT NULL DEFAULT 'none',   -- whatsapp | email | none (not reached yet)
  xp_given     INT NOT NULL DEFAULT 0,
  badge_given  BOOLEAN NOT NULL DEFAULT FALSE,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  sent_at      DATETIME(3) NULL,
  PRIMARY KEY (learner_id, year),
  KEY idx_bw_org (org_id, year),
  CONSTRAINT fk_bw_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_bw_learner FOREIGN KEY (learner_id, org_id) REFERENCES learners (id, org_id),
  CONSTRAINT chk_bw_channel CHECK (channel IN ('whatsapp','email','none'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- build-at-home challenges
CREATE TABLE challenges (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  batch_id     VARCHAR(36) NOT NULL,
  title        VARCHAR(120) NOT NULL,
  brief        VARCHAR(1000) NOT NULL,       -- what to build, in the trainer's words
  xp           INT NOT NULL DEFAULT 30,
  due_date     DATE NOT NULL,
  status       VARCHAR(8) NOT NULL DEFAULT 'draft',    -- draft | sent | closed
  created_by   VARCHAR(36) NOT NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  sent_at      DATETIME(3) NULL,
  KEY idx_ch_batch (batch_id, created_at),
  KEY idx_ch_org (org_id, status, due_date),
  CONSTRAINT fk_ch_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_ch_status CHECK (status IN ('draft','sent','closed')),
  CONSTRAINT chk_ch_xp CHECK (xp BETWEEN 0 AND 500)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Which families were told, and how (only a delivered message is recorded, so a family not reached can be tried again).
CREATE TABLE challenge_sends (
  challenge_id VARCHAR(36) NOT NULL,
  learner_id   VARCHAR(36) NOT NULL,
  channel      VARCHAR(10) NOT NULL,         -- whatsapp | email
  sent_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (challenge_id, learner_id),
  CONSTRAINT fk_chs_ch FOREIGN KEY (challenge_id) REFERENCES challenges(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- What the child sent back. One entry per child per challenge; sending again replaces a pending one.
CREATE TABLE challenge_entries (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  challenge_id VARCHAR(36) NOT NULL,
  learner_id   VARCHAR(36) NOT NULL,
  source       VARCHAR(10) NOT NULL,         -- whatsapp | family_page
  media_id     VARCHAR(36) NOT NULL,         -- the photo / video (wa_media: as received on WhatsApp, or uploaded on the family page)
  kind         VARCHAR(8) NOT NULL,          -- image | video
  caption      VARCHAR(500) NULL,
  status       VARCHAR(10) NOT NULL DEFAULT 'pending',   -- pending | approved | returned
  note         VARCHAR(300) NULL,            -- the trainer's word back (shown to the family)
  xp_awarded   INT NOT NULL DEFAULT 0,
  decided_by   VARCHAR(36) NULL,
  decided_at   DATETIME(3) NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_che_once (challenge_id, learner_id),
  KEY idx_che_org (org_id, status, created_at),
  CONSTRAINT fk_che_ch FOREIGN KEY (challenge_id) REFERENCES challenges(id) ON DELETE CASCADE,
  CONSTRAINT fk_che_learner FOREIGN KEY (learner_id, org_id) REFERENCES learners (id, org_id),
  CONSTRAINT chk_che_status CHECK (status IN ('pending','approved','returned')),
  CONSTRAINT chk_che_kind CHECK (kind IN ('image','video'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- online admission form with accepted terms
-- Terms are never edited in place: a change is a new version, so every signed form points at the exact words the parent agreed to.
CREATE TABLE admission_terms (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  version      INT NOT NULL,
  body         MEDIUMTEXT NOT NULL,
  body_sha256  CHAR(64) NOT NULL,
  created_by   VARCHAR(36) NOT NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_at_version (org_id, version),
  CONSTRAINT fk_at_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE admission_forms (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  form_no      VARCHAR(24) NOT NULL,
  learner_id   VARCHAR(36) NOT NULL,
  parent_id    VARCHAR(36) NOT NULL,
  answers      JSON NOT NULL,                -- what the parent typed, exactly as submitted
  course_id    VARCHAR(36) NULL,
  terms_id     VARCHAR(36) NOT NULL,
  terms_version INT NOT NULL,
  terms_sha256 CHAR(64) NOT NULL,
  signed_name  VARCHAR(120) NOT NULL,        -- the parent typed their full name to sign
  accepted_at  DATETIME(3) NOT NULL,         -- server time when the form with the ticked box arrived
  ip           VARCHAR(64) NULL,
  user_agent   VARCHAR(300) NULL,
  lang         VARCHAR(2) NOT NULL DEFAULT 'en',
  status       VARCHAR(10) NOT NULL DEFAULT 'new',   -- new | admitted | closed
  reviewed_by  VARCHAR(36) NULL,
  reviewed_at  DATETIME(3) NULL,
  copy_sent    VARCHAR(10) NULL,             -- whatsapp | email: how the parent's PDF copy went out
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_af_no (org_id, form_no),
  KEY idx_af_org (org_id, status, created_at),
  KEY idx_af_learner (learner_id),
  CONSTRAINT fk_af_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_af_terms FOREIGN KEY (terms_id) REFERENCES admission_terms(id),
  CONSTRAINT fk_af_learner FOREIGN KEY (learner_id, org_id) REFERENCES learners (id, org_id),
  CONSTRAINT chk_af_status CHECK (status IN ('new','admitted','closed'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
