-- Phase 55: workshop results, photo consent, school contracts signed online, school sales pipeline, branch expenses and profit,
-- offline-safe attendance (no tables), monthly restore check, two-step sign-in for staff, trainer distances, franchise view.

-- ---------------------------------------------------------------- 2. photo consent (builds on showcase_consent from Phase 35)
-- unknown until a family answers; only 'yes' allows a child's photo on share cards; 'no' is shown to trainers when they post a class photo
ALTER TABLE learners
  ADD COLUMN photo_consent VARCHAR(8) NOT NULL DEFAULT 'unknown',
  ADD COLUMN photo_consent_at DATETIME(3) NULL,
  ADD COLUMN photo_consent_source VARCHAR(12) NULL,          -- staff | parent | admission
  ADD COLUMN photo_consent_by VARCHAR(36) NULL,
  ADD CONSTRAINT chk_learner_photo_consent CHECK (photo_consent IN ('unknown','yes','no'));
-- families who already agreed to the public showcase have agreed to their child's work and photo being shown
UPDATE learners SET photo_consent = 'yes', photo_consent_source = 'parent', photo_consent_at = NOW(3) WHERE showcase_consent = TRUE AND erased_at IS NULL;
ALTER TABLE class_logs ADD COLUMN photo_consent_checked TINYINT(1) NOT NULL DEFAULT 0;

-- ---------------------------------------------------------------- 3. school agreements signed online (OTP to the school's contact on file)
ALTER TABLE partner_agreements
  ADD COLUMN sign_token_hash CHAR(64) NULL,
  ADD COLUMN sign_sent_at DATETIME(3) NULL,
  ADD COLUMN sign_expires_at DATETIME(3) NULL,
  ADD COLUMN sign_terms TEXT NULL,                           -- the exact text the school agreed to (frozen when sent)
  ADD COLUMN sign_terms_sha256 CHAR(64) NULL,
  ADD COLUMN signed_at DATETIME(3) NULL,
  ADD COLUMN signer_name VARCHAR(120) NULL,
  ADD COLUMN signer_title VARCHAR(120) NULL,
  ADD COLUMN signed_via VARCHAR(80) NULL,                    -- "e-mail a***@school.in" / "WhatsApp +91******3210"
  ADD COLUMN signed_ip VARCHAR(64) NULL,
  ADD COLUMN signed_user_agent VARCHAR(300) NULL,
  ADD UNIQUE KEY uq_pa_sign_token (sign_token_hash);
CREATE TABLE agreement_sign_codes (
  id            VARCHAR(36) PRIMARY KEY,
  agreement_id  VARCHAR(36) NOT NULL,
  code_hash     CHAR(64) NOT NULL,
  sent_to       VARCHAR(120) NOT NULL,
  attempts      INT NOT NULL DEFAULT 0,
  expires_at    DATETIME(3) NOT NULL,
  used_at       DATETIME(3) NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_asc_agreement (agreement_id, created_at)
);

-- ---------------------------------------------------------------- 4. school sales pipeline (on the existing school records) + 9. school location
ALTER TABLE demo_partners
  ADD COLUMN stage VARCHAR(12) NOT NULL DEFAULT 'prospect',
  ADD COLUMN stage_changed_at DATETIME(3) NULL,
  ADD COLUMN deal_value_paise BIGINT NULL,
  ADD COLUMN owner_user_id VARCHAR(36) NULL,
  ADD COLUMN next_followup_on DATE NULL,
  ADD COLUMN followup_notified_on DATE NULL,
  ADD COLUMN lost_reason VARCHAR(300) NULL,
  ADD COLUMN pipeline_note VARCHAR(1000) NULL,
  ADD COLUMN address VARCHAR(300) NULL,
  ADD COLUMN lat DECIMAL(9,6) NULL,
  ADD COLUMN lng DECIMAL(9,6) NULL,
  ADD CONSTRAINT chk_partner_stage CHECK (stage IN ('prospect','contacted','workshop','proposal','contract','lost'));
-- where existing schools already are
UPDATE demo_partners p SET stage = 'workshop' WHERE EXISTS (SELECT 1 FROM school_workshops w WHERE w.partner_id = p.id AND w.status <> 'cancelled');
UPDATE demo_partners p SET stage = 'contract' WHERE EXISTS (SELECT 1 FROM partner_agreements a WHERE a.partner_id = p.id AND a.status = 'active');
UPDATE demo_partners SET stage_changed_at = created_at;

-- ---------------------------------------------------------------- 5. expenses per branch
INSERT INTO permissions (id, code, description) VALUES
  (UUID(), 'expense:manage', 'Record and change expenses (rent, kits, marketing...) for branches'),
  (UUID(), 'franchise:read', 'See the centres that run under this organization (totals only) and their royalties');
INSERT INTO role_permissions (role_id, permission_id)
  SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'expense:manage' WHERE r.code IN ('super_admin', 'org_admin', 'owner', 'accountant')
  ON DUPLICATE KEY UPDATE role_id = r.id;
INSERT INTO role_permissions (role_id, permission_id)
  SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'franchise:read' WHERE r.code IN ('super_admin', 'org_admin', 'owner')
  ON DUPLICATE KEY UPDATE role_id = r.id;
CREATE TABLE org_expenses (
  id             VARCHAR(36) PRIMARY KEY,
  org_id         VARCHAR(36) NOT NULL,
  branch_id      VARCHAR(36) NULL,                         -- NULL: not tied to a branch (head office)
  category       VARCHAR(16) NOT NULL,
  amount_paise   BIGINT NOT NULL,
  spent_on       DATE NOT NULL,
  paid_from      VARCHAR(8) NOT NULL DEFAULT 'bank',
  vendor         VARCHAR(120) NULL,
  note           VARCHAR(500) NULL,
  receipt_file_id VARCHAR(36) NULL,
  created_by     VARCHAR(36) NOT NULL,
  created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  deleted_at     DATETIME(3) NULL,
  KEY idx_exp_org_date (org_id, spent_on),
  CONSTRAINT chk_exp_category CHECK (category IN ('rent','salaries','kits','marketing','utilities','travel','repairs','software','other')),
  CONSTRAINT chk_exp_paid_from CHECK (paid_from IN ('cash','bank')),
  CONSTRAINT chk_exp_amount CHECK (amount_paise > 0)
);
ALTER TABLE organizations ADD COLUMN acct_expense_ledger VARCHAR(80) NULL;

-- ---------------------------------------------------------------- 7. monthly restore check
CREATE TABLE db_restore_checks (
  id            VARCHAR(36) PRIMARY KEY,
  backup_id     VARCHAR(36) NULL,
  kind          VARCHAR(8) NOT NULL DEFAULT 'auto',
  status        VARCHAR(8) NOT NULL DEFAULT 'running',    -- running | ok | failed
  tables_count  INT NULL,
  rows_count    BIGINT NULL,
  error         VARCHAR(500) NULL,
  started_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  finished_at   DATETIME(3) NULL,
  KEY idx_rc_started (started_at)
);

-- ---------------------------------------------------------------- 8. two-step sign-in (authenticator app) for staff
ALTER TABLE users
  ADD COLUMN totp_secret VARCHAR(200) NULL,                -- sealed (AES-256-GCM), set while setting up and once on
  ADD COLUMN totp_enabled_at DATETIME(3) NULL,
  ADD COLUMN totp_recovery TEXT NULL,                      -- JSON list of sha256 hashes of unused recovery codes
  ADD COLUMN totp_last_step BIGINT NULL;                   -- the last 30-second step used, so a code works once
ALTER TABLE organizations ADD COLUMN mfa_required TINYINT(1) NOT NULL DEFAULT 0;

-- ---------------------------------------------------------------- 9. trainer distances
CREATE TABLE trainer_locations (
  user_id       VARCHAR(36) PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  label         VARCHAR(160) NULL,
  lat           DECIMAL(9,6) NOT NULL,
  lng           DECIMAL(9,6) NOT NULL,
  updated_by    VARCHAR(36) NULL,
  updated_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_tl_org (org_id)
);
ALTER TABLE school_workshops ADD COLUMN lat DECIMAL(9,6) NULL, ADD COLUMN lng DECIMAL(9,6) NULL;
ALTER TABLE workshop_settings ADD COLUMN travel_rate_paise_per_km INT NULL;   -- the organization's own rate; no estimate when empty

-- ---------------------------------------------------------------- 10. franchise
ALTER TABLE organizations
  ADD COLUMN franchise_parent_id VARCHAR(36) NULL,
  ADD COLUMN royalty_percent DECIMAL(5,2) NULL,
  ADD KEY idx_org_franchise_parent (franchise_parent_id);
CREATE TABLE franchise_royalties (
  id              VARCHAR(36) PRIMARY KEY,
  parent_org_id   VARCHAR(36) NOT NULL,
  org_id          VARCHAR(36) NOT NULL,
  month           CHAR(7) NOT NULL,
  collected_paise BIGINT NOT NULL,
  percent         DECIMAL(5,2) NOT NULL,
  due_paise       BIGINT NOT NULL,
  received_on     DATE NOT NULL,
  reference       VARCHAR(120) NULL,
  recorded_by     VARCHAR(36) NOT NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_royalty_month (org_id, month)
);
