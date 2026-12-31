-- Seven HR features: Form 16, loans repaid from salary, salary revisions, company assets, 360° feedback and pulse surveys,
-- probation and notice periods (with the final-settlement deadline), and a public careers page with offer approval.

-- ---------------------------------------------------------------- 1. Form 16 (files from TRACES, uploaded by HR)
CREATE TABLE hr_form16 (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  user_id      VARCHAR(36) NOT NULL,
  fy           CHAR(7)     NOT NULL,                       -- e.g. 2025-26
  part         VARCHAR(4)  NOT NULL,                       -- A | B | AB (both parts in one file)
  document_id  VARCHAR(36) NOT NULL,                       -- the hr_documents row the employee sees
  file_id      VARCHAR(36) NOT NULL,
  uploaded_by  VARCHAR(36) NOT NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_hrf16 (org_id, user_id, fy, part),
  KEY idx_hrf16_fy (org_id, fy),
  CONSTRAINT fk_hrf16_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrf16_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_hrf16_part CHECK (part IN ('A','B','AB'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 2. loans (the salary-advance table, extended)
ALTER TABLE hr_advances
  ADD COLUMN kind           VARCHAR(8)   NOT NULL DEFAULT 'advance' AFTER user_id,
  ADD COLUMN purpose        VARCHAR(120) NULL AFTER kind,
  ADD COLUMN instalments    INT          NULL AFTER instalment_paise,
  ADD COLUMN decided_by     VARCHAR(36)  NULL,
  ADD COLUMN decided_at     DATETIME(3)  NULL,
  ADD COLUMN decision_note  VARCHAR(300) NULL;
ALTER TABLE hr_advances MODIFY COLUMN status VARCHAR(10) NOT NULL DEFAULT 'active';
ALTER TABLE hr_advances DROP CONSTRAINT chk_hradv_status;
ALTER TABLE hr_advances ADD CONSTRAINT chk_hradv_status CHECK (status IN ('requested','active','closed','rejected'));
ALTER TABLE hr_advances ADD CONSTRAINT chk_hradv_kind CHECK (kind IN ('advance','loan'));
ALTER TABLE hr_advance_recoveries
  ADD COLUMN kind        VARCHAR(10)  NOT NULL DEFAULT 'salary',  -- salary | settlement | prepay
  ADD COLUMN paid_on     DATE         NULL,
  ADD COLUMN reference   VARCHAR(80)  NULL,
  ADD COLUMN recorded_by VARCHAR(36)  NULL;
UPDATE hr_advance_recoveries SET kind = 'settlement' WHERE settlement_id IS NOT NULL;
ALTER TABLE hr_advance_recoveries ADD CONSTRAINT chk_hradvrec_kind CHECK (kind IN ('salary','settlement','prepay'));

-- ---------------------------------------------------------------- 3. salary revisions (history, approval, arrears)
CREATE TABLE hr_salary_revisions (
  id               VARCHAR(36)  NOT NULL PRIMARY KEY,
  org_id           VARCHAR(36)  NOT NULL,
  user_id          VARCHAR(36)  NOT NULL,
  effective_from   DATE         NOT NULL,                  -- always the 1st of a month
  kind             VARCHAR(12)  NOT NULL DEFAULT 'increment',
  cycle_name       VARCHAR(80)  NULL,                      -- e.g. "April 2026 increments"
  old_basic_paise  BIGINT NOT NULL, old_hra_paise BIGINT NOT NULL, old_allow_paise BIGINT NOT NULL,
  new_basic_paise  BIGINT NOT NULL, new_hra_paise BIGINT NOT NULL, new_allow_paise BIGINT NOT NULL,
  old_designation  VARCHAR(80)  NULL,
  new_designation  VARCHAR(80)  NULL,
  reason           VARCHAR(300) NULL,
  status           VARCHAR(10)  NOT NULL DEFAULT 'pending',  -- pending | approved (waiting for its date) | applied | rejected | cancelled
  arrears_paise    BIGINT       NOT NULL DEFAULT 0,
  arrears_month    CHAR(7)      NULL,
  bonus_id         VARCHAR(36)  NULL,                      -- the arrears line added to the next salary
  letter_id        VARCHAR(36)  NULL,
  created_by       VARCHAR(36)  NOT NULL,
  created_at       DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  decided_by       VARCHAR(36)  NULL,
  decided_at       DATETIME(3)  NULL,
  decision_note    VARCHAR(300) NULL,
  applied_at       DATETIME(3)  NULL,
  KEY idx_hrsal_user (org_id, user_id, effective_from),
  KEY idx_hrsal_status (org_id, status),
  CONSTRAINT fk_hrsal_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrsal_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_hrsal_kind CHECK (kind IN ('increment','promotion','correction','other')),
  CONSTRAINT chk_hrsal_status CHECK (status IN ('pending','approved','applied','rejected','cancelled')),
  CONSTRAINT chk_hrsal_amt CHECK (new_basic_paise >= 0 AND new_hra_paise >= 0 AND new_allow_paise >= 0 AND arrears_paise >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE hr_bonuses DROP CONSTRAINT chk_hrbonus_kind;
ALTER TABLE hr_bonuses ADD CONSTRAINT chk_hrbonus_kind CHECK (kind IN ('bonus','incentive','arrears'));

-- ---------------------------------------------------------------- 4. company assets
CREATE TABLE hr_assets (
  id             VARCHAR(36)  NOT NULL PRIMARY KEY,
  org_id         VARCHAR(36)  NOT NULL,
  tag            VARCHAR(40)  NOT NULL,                    -- the asset number written on it
  name           VARCHAR(120) NOT NULL,
  category       VARCHAR(12)  NOT NULL DEFAULT 'other',
  serial_no      VARCHAR(80)  NULL,
  purchase_date  DATE         NULL,
  cost_paise     BIGINT       NULL,
  status         VARCHAR(10)  NOT NULL DEFAULT 'available',
  assigned_to    VARCHAR(36)  NULL,
  issued_on      DATE         NULL,
  acknowledged_at DATETIME(3) NULL,
  notes          VARCHAR(500) NULL,
  created_by     VARCHAR(36)  NOT NULL,
  created_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_hrasset_tag (org_id, tag),
  KEY idx_hrasset_user (org_id, assigned_to),
  CONSTRAINT fk_hrasset_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_hrasset_cat CHECK (category IN ('laptop','phone','tablet','sim','vehicle','id_card','robot_kit','furniture','other')),
  CONSTRAINT chk_hrasset_status CHECK (status IN ('available','issued','repair','retired','lost'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE hr_asset_events (
  id          VARCHAR(36)  NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36)  NOT NULL,
  asset_id    VARCHAR(36)  NOT NULL,
  kind        VARCHAR(12)  NOT NULL,
  user_id     VARCHAR(36)  NULL,
  note        VARCHAR(300) NULL,
  actor_id    VARCHAR(36)  NULL,
  created_at  DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrassetev (asset_id, created_at),
  CONSTRAINT fk_hrassetev_asset FOREIGN KEY (asset_id) REFERENCES hr_assets(id),
  CONSTRAINT chk_hrassetev_kind CHECK (kind IN ('added','issued','acknowledged','returned','repair','repaired','retired','lost','found','edited'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 5. 360° feedback inside review cycles, and repeating pulse surveys
CREATE TABLE hr_review_feedback (
  id            VARCHAR(36)  NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36)  NOT NULL,
  review_id     VARCHAR(36)  NOT NULL,
  giver_id      VARCHAR(36)  NOT NULL,
  relation      VARCHAR(8)   NOT NULL DEFAULT 'peer',      -- peer | report | manager | other
  status        VARCHAR(10)  NOT NULL DEFAULT 'requested', -- requested | submitted | declined
  rating        TINYINT      NULL,
  strengths     TEXT         NULL,
  improve       TEXT         NULL,
  requested_by  VARCHAR(36)  NOT NULL,
  created_at    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  submitted_at  DATETIME(3)  NULL,
  UNIQUE KEY uq_hrfb (review_id, giver_id),
  KEY idx_hrfb_giver (org_id, giver_id, status),
  CONSTRAINT fk_hrfb_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrfb_review FOREIGN KEY (review_id) REFERENCES hr_reviews(id),
  CONSTRAINT chk_hrfb_rel CHECK (relation IN ('peer','report','manager','other')),
  CONSTRAINT chk_hrfb_status CHECK (status IN ('requested','submitted','declined')),
  CONSTRAINT chk_hrfb_rating CHECK (rating IS NULL OR rating BETWEEN 1 AND 5)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE hr_surveys
  ADD COLUMN repeat_days INT         NULL,                 -- a pulse: a new round opens every N days
  ADD COLUMN series_id   VARCHAR(36) NULL,                 -- the first round's id, shared by every round
  ADD COLUMN round_no    INT         NOT NULL DEFAULT 1,
  ADD KEY idx_hrsurvey_series (series_id);

-- ---------------------------------------------------------------- 6. probation, resignation and notice period
ALTER TABLE hr_employees
  ADD COLUMN probation_end      DATE         NULL,
  ADD COLUMN confirmed_on       DATE         NULL,
  ADD COLUMN notice_days        INT          NULL,         -- this person's notice period (else the company default)
  ADD COLUMN resign_status      VARCHAR(10)  NULL,         -- submitted | accepted | withdrawn
  ADD COLUMN resigned_on        DATE         NULL,
  ADD COLUMN resign_reason      VARCHAR(500) NULL,
  ADD COLUMN last_day_planned   DATE         NULL,
  ADD COLUMN notice_waived      BOOLEAN      NOT NULL DEFAULT FALSE,
  ADD COLUMN lifecycle_reminded VARCHAR(60)  NULL;         -- which reminder was last sent, so each goes once
ALTER TABLE hr_employees ADD CONSTRAINT chk_hremp_resign CHECK (resign_status IS NULL OR resign_status IN ('submitted','accepted','withdrawn'));
ALTER TABLE hr_settings
  ADD COLUMN probation_months       INT     NOT NULL DEFAULT 6,
  ADD COLUMN notice_days            INT     NOT NULL DEFAULT 30,
  ADD COLUMN probation_notice_days  INT     NOT NULL DEFAULT 15,
  ADD COLUMN settle_within_days     INT     NOT NULL DEFAULT 2,     -- working days after the last day to pay the final settlement
  ADD COLUMN offer_approval         BOOLEAN NOT NULL DEFAULT FALSE;  -- when on, an offer letter needs an owner/admin approval first
ALTER TABLE hr_settlements ADD COLUMN deadline_alerted BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE hr_letter_templates DROP CONSTRAINT chk_hrlt_kind;
ALTER TABLE hr_letter_templates ADD CONSTRAINT chk_hrlt_kind CHECK (kind IN ('offer','appointment','salary_certificate','experience','relieving','address_proof','increment','confirmation','other'));

-- ---------------------------------------------------------------- 7. careers page and offer approval
ALTER TABLE hr_jobs
  ADD COLUMN is_public        BOOLEAN     NOT NULL DEFAULT FALSE,
  ADD COLUMN employment_type  VARCHAR(12) NULL,            -- full_time | part_time | contract | internship
  ADD COLUMN salary_range     VARCHAR(60) NULL,
  ADD COLUMN closes_on        DATE        NULL;
ALTER TABLE hr_candidates
  ADD COLUMN cover_note        TEXT        NULL,
  ADD COLUMN consent_at        DATETIME(3) NULL,
  ADD COLUMN offer_status      VARCHAR(10) NULL,           -- pending | approved | rejected
  ADD COLUMN offer_requested_by VARCHAR(36) NULL,
  ADD COLUMN offer_decided_by  VARCHAR(36) NULL,
  ADD COLUMN offer_decided_at  DATETIME(3) NULL,
  ADD COLUMN offer_note        VARCHAR(300) NULL,
  ADD COLUMN upload_token_hash CHAR(64)    NULL,           -- a careers applicant attaches the CV with this, for 30 minutes
  ADD COLUMN upload_token_until DATETIME(3) NULL;
ALTER TABLE hr_candidates ADD CONSTRAINT chk_hrcand_offer CHECK (offer_status IS NULL OR offer_status IN ('pending','approved','rejected'));
