-- Phase 63: 30 features across Engage, admissions, learning, finance, HR/operations and the platform.
-- New tables only, plus new nullable columns; nothing existing is changed or removed.

-- ---------------------------------------------------------------- permissions
INSERT INTO permissions (id, code, description) VALUES
  (UUID(), 'fee:discount_approve', 'Approve or reject discount requests above the school''s discount limit'),
  (UUID(), 'ops:audit', 'Run branch audit checklists and see branch audit scores'),
  (UUID(), 'data:export', 'Download a full export of the organization''s data');
INSERT INTO role_permissions (role_id, permission_id)
  SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN ('fee:discount_approve','data:export') WHERE r.code IN ('super_admin','owner','org_admin')
  ON DUPLICATE KEY UPDATE role_id = r.id;
INSERT INTO role_permissions (role_id, permission_id)
  SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'ops:audit' WHERE r.code IN ('super_admin','owner','org_admin','branch_admin')
  ON DUPLICATE KEY UPDATE role_id = r.id;

-- ---------------------------------------------------------------- settings for this phase (one row per organization)
CREATE TABLE org_p63_settings (
  org_id               VARCHAR(36) NOT NULL PRIMARY KEY,
  sms_provider         VARCHAR(20) NULL,              -- msg91
  sms_authkey_enc      TEXT NULL,
  sms_sender           VARCHAR(12) NULL,
  sms_fallback_on      BOOLEAN NOT NULL DEFAULT FALSE,
  sms_marketing_on     BOOLEAN NOT NULL DEFAULT FALSE,   -- marketing fallbacks need DLT promotional templates and consent
  callback_on          BOOLEAN NOT NULL DEFAULT FALSE,
  callback_from        TINYINT NOT NULL DEFAULT 10,
  callback_to          TINYINT NOT NULL DEFAULT 19,
  callback_slot_min    SMALLINT NOT NULL DEFAULT 30,
  wallet_on            BOOLEAN NOT NULL DEFAULT FALSE,   -- referral rewards go to the family wallet and are used on the next fee
  counsel_on           BOOLEAN NOT NULL DEFAULT FALSE,
  counsel_days         VARCHAR(20) NOT NULL DEFAULT '1,2,3,4,5,6',
  counsel_from         TINYINT NOT NULL DEFAULT 10,
  counsel_to           TINYINT NOT NULL DEFAULT 18,
  counsel_slot_min     SMALLINT NOT NULL DEFAULT 30,
  counsel_meeting_url  VARCHAR(500) NULL,               -- used when Google Meet links are not set up
  helper_on            BOOLEAN NOT NULL DEFAULT FALSE,   -- AI homework helper for learners
  helper_daily_limit   SMALLINT NOT NULL DEFAULT 20,
  face_on              BOOLEAN NOT NULL DEFAULT FALSE,
  face_threshold       TINYINT NOT NULL DEFAULT 90,
  ig_comments_on       BOOLEAN NOT NULL DEFAULT FALSE,
  wa_catalog_id        VARCHAR(40) NULL,
  wa_catalog_synced_at DATETIME(3) NULL,
  wa_catalog_error     VARCHAR(300) NULL,
  updated_by           VARCHAR(36) NULL,
  updated_at           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_p63_p63s_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 1. SMS fallback
CREATE TABLE sms_templates (
  id              VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id          VARCHAR(36) NOT NULL,
  wa_template_id  VARCHAR(36) NOT NULL,                -- the WhatsApp template this SMS stands in for
  dlt_template_id VARCHAR(60) NOT NULL,                -- the MSG91 template id (DLT approved)
  body_preview    VARCHAR(500) NULL,
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  created_by      VARCHAR(36) NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_smst (org_id, wa_template_id),
  CONSTRAINT fk_p63_smst_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE sms_outbox (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  phone         VARCHAR(20) NOT NULL,
  source_key    VARCHAR(160) NOT NULL,                 -- campaign recipient or message this SMS replaces: one SMS at most
  sms_template_id VARCHAR(36) NULL,
  vars          JSON NULL,
  status        VARCHAR(12) NOT NULL DEFAULT 'queued', -- queued | sent | failed
  provider_id   VARCHAR(120) NULL,
  error         VARCHAR(300) NULL,
  wa_error      VARCHAR(300) NULL,
  attempts      TINYINT NOT NULL DEFAULT 0,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  sent_at       DATETIME(3) NULL,
  UNIQUE KEY uq_smso_source (org_id, source_key),
  KEY idx_smso_status (status, created_at),
  CONSTRAINT fk_p63_smso_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 2. Instagram / Facebook comment auto-reply
CREATE TABLE social_comment_rules (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  keyword      VARCHAR(40) NOT NULL,
  dm_text      VARCHAR(1000) NOT NULL,
  public_reply VARCHAR(300) NULL,
  active       BOOLEAN NOT NULL DEFAULT TRUE,
  hits         INT NOT NULL DEFAULT 0,
  created_by   VARCHAR(36) NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_scr (org_id, keyword),
  CONSTRAINT fk_p63_scr_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE social_comment_log (
  comment_id   VARCHAR(80) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  channel      VARCHAR(12) NOT NULL,
  rule_id      VARCHAR(36) NULL,
  author       VARCHAR(120) NULL,
  text         VARCHAR(500) NULL,
  dm_status    VARCHAR(12) NOT NULL,                   -- sent | failed | no_match
  reply_status VARCHAR(12) NULL,
  error        VARCHAR(300) NULL,
  at           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_scl_org (org_id, at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 3. WhatsApp catalogue sync
ALTER TABLE shop_products ADD COLUMN wa_synced_at DATETIME(3) NULL, ADD COLUMN wa_sync_error VARCHAR(300) NULL;

-- ---------------------------------------------------------------- 5. A/B test campaigns
CREATE TABLE wa_ab_tests (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  name        VARCHAR(160) NOT NULL,
  campaign_a  VARCHAR(36) NOT NULL,
  campaign_b  VARCHAR(36) NOT NULL,
  test_pct    TINYINT NOT NULL DEFAULT 20,
  metric      VARCHAR(12) NOT NULL DEFAULT 'replies',  -- replies | reads | clicks
  wait_hours  SMALLINT NOT NULL DEFAULT 4,
  status      VARCHAR(16) NOT NULL DEFAULT 'draft',    -- draft | testing | done | cancelled
  winner      CHAR(1) NULL,
  result      JSON NULL,
  started_at  DATETIME(3) NULL,
  decide_at   DATETIME(3) NULL,
  decided_at  DATETIME(3) NULL,
  rest_sent   INT NULL,
  created_by  VARCHAR(36) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_ab_due (status, decide_at),
  CONSTRAINT fk_p63_ab_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 6. call-me requests
CREATE TABLE callback_requests (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  phone       VARCHAR(40) NOT NULL,
  name        VARCHAR(120) NULL,
  slot_at     DATETIME(3) NOT NULL,
  note        VARCHAR(500) NULL,
  source      VARCHAR(20) NOT NULL DEFAULT 'whatsapp',
  status      VARCHAR(12) NOT NULL DEFAULT 'open',     -- open | done | missed | cancelled
  outcome     VARCHAR(300) NULL,
  assigned_to VARCHAR(36) NULL,
  created_by  VARCHAR(36) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  done_at     DATETIME(3) NULL,
  done_by     VARCHAR(36) NULL,
  KEY idx_cb_org (org_id, status, slot_at),
  CONSTRAINT fk_p63_cb_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 8. lead source costs (fairs, print, etc.)
CREATE TABLE lead_source_costs (
  org_id       VARCHAR(36) NOT NULL,
  month        CHAR(7) NOT NULL,
  source       VARCHAR(80) NOT NULL,
  amount_paise BIGINT NOT NULL,
  note         VARCHAR(200) NULL,
  updated_by   VARCHAR(36) NULL,
  PRIMARY KEY (org_id, month, source),
  CONSTRAINT fk_p63_lsc_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 9. family wallet
CREATE TABLE family_wallet (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  learner_id   VARCHAR(36) NOT NULL,
  amount_paise BIGINT NOT NULL,                        -- + credit, - used
  kind         VARCHAR(12) NOT NULL,                   -- referral | manual | used | reversed
  ref_id       VARCHAR(36) NULL,                       -- friend learner id, or the fee it was used on
  note         VARCHAR(300) NULL,
  created_by   VARCHAR(36) NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_fw_learner (org_id, learner_id, created_at),
  UNIQUE KEY uq_fw_referral (org_id, kind, ref_id, learner_id),
  CONSTRAINT fk_p63_fw_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 10. online counselling bookings
CREATE TABLE counsel_bookings (
  id             VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id         VARCHAR(36) NOT NULL,
  counsellor_id  VARCHAR(36) NOT NULL,
  starts_at      DATETIME(3) NOT NULL,
  ends_at        DATETIME(3) NOT NULL,
  name           VARCHAR(120) NOT NULL,
  phone          VARCHAR(20) NOT NULL,
  email          VARCHAR(190) NULL,
  child_name     VARCHAR(120) NULL,
  note           VARCHAR(500) NULL,
  learner_id     VARCHAR(36) NULL,
  meet_url       VARCHAR(500) NULL,
  meet_source    VARCHAR(12) NULL,                     -- google | fixed
  meet_error     VARCHAR(300) NULL,
  calendar_event_id VARCHAR(200) NULL,
  status         VARCHAR(12) NOT NULL DEFAULT 'booked', -- booked | done | no_show | cancelled
  slot_key       VARCHAR(80) NULL,                     -- counsellor + start, while booked: one booking per slot
  created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_cbk_slot (slot_key),
  KEY idx_cbk_org (org_id, starts_at),
  CONSTRAINT fk_p63_cbk_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 11. learner merges (the merged record is kept, marked deleted)
CREATE TABLE learner_merges (
  id         VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id     VARCHAR(36) NOT NULL,
  kept_id    VARCHAR(36) NOT NULL,
  merged_id  VARCHAR(36) NOT NULL,
  moved      JSON NULL,
  left_behind JSON NULL,
  merged_by  VARCHAR(36) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_lm_org (org_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE learner_not_duplicates (
  org_id VARCHAR(36) NOT NULL,
  a_id   VARCHAR(36) NOT NULL,
  b_id   VARCHAR(36) NOT NULL,
  marked_by VARCHAR(36) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (org_id, a_id, b_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 13. a child's public portfolio page
CREATE TABLE portfolio_pages (
  learner_id VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id     VARCHAR(36) NOT NULL,
  token      VARCHAR(40) NOT NULL,
  enabled    BOOLEAN NOT NULL DEFAULT TRUE,
  views      INT NOT NULL DEFAULT 0,
  created_by VARCHAR(36) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_pp_token (token),
  CONSTRAINT fk_p63_pp_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 14. skill levels
CREATE TABLE skill_tracks (
  id         VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id     VARCHAR(36) NOT NULL,
  name       VARCHAR(120) NOT NULL,
  levels     JSON NOT NULL,                            -- [{ level, title, skills: [{ key, label }], certificate_design_id }]
  status     VARCHAR(12) NOT NULL DEFAULT 'active',
  created_by VARCHAR(36) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_p63_st_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE learner_skill_checks (
  org_id      VARCHAR(36) NOT NULL,
  learner_id  VARCHAR(36) NOT NULL,
  track_id    VARCHAR(36) NOT NULL,
  skill_key   VARCHAR(40) NOT NULL,
  verified_by VARCHAR(36) NULL,
  verified_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (learner_id, track_id, skill_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE learner_skill_levels (
  org_id         VARCHAR(36) NOT NULL,
  learner_id     VARCHAR(36) NOT NULL,
  track_id       VARCHAR(36) NOT NULL,
  level          TINYINT NOT NULL,
  reached_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  certificate_id VARCHAR(36) NULL,
  PRIMARY KEY (learner_id, track_id, level)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 15. AI homework helper
CREATE TABLE homework_chats (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  learner_id  VARCHAR(36) NOT NULL,
  asked_by    VARCHAR(36) NULL,
  question    VARCHAR(1000) NOT NULL,
  answer      TEXT NULL,
  sources     JSON NULL,
  answered    BOOLEAN NOT NULL DEFAULT FALSE,           -- false: not in the course material, or AI not set up
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hc_learner (org_id, learner_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 16. recordings added by hand (non-Zoom classes)
ALTER TABLE class_recordings ADD COLUMN title VARCHAR(160) NULL, ADD COLUMN added_by VARCHAR(36) NULL;

-- ---------------------------------------------------------------- 17. UPI QR per invoice
CREATE TABLE fee_qr_codes (
  id              VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id          VARCHAR(36) NOT NULL,
  learner_id      VARCHAR(36) NOT NULL,
  installment_ids JSON NOT NULL,
  amount_paise    BIGINT NOT NULL,
  provider_qr_id  VARCHAR(60) NULL,
  image_url       VARCHAR(500) NULL,
  status          VARCHAR(12) NOT NULL DEFAULT 'active', -- active | paid | closed
  payment_id      VARCHAR(36) NULL,
  close_by        DATETIME(3) NULL,
  created_by      VARCHAR(36) NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  paid_at         DATETIME(3) NULL,
  UNIQUE KEY uq_fqr_provider (provider_qr_id),
  KEY idx_fqr_learner (org_id, learner_id),
  CONSTRAINT fk_p63_fqr_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 18. discount requests
CREATE TABLE fee_discount_requests (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  learner_fee_id VARCHAR(36) NOT NULL,
  learner_id    VARCHAR(36) NOT NULL,
  type          VARCHAR(8) NOT NULL,                   -- percent | amount
  value         DECIMAL(12,2) NOT NULL,
  percent       DECIMAL(6,2) NOT NULL,
  reason        VARCHAR(300) NOT NULL,
  status        VARCHAR(12) NOT NULL DEFAULT 'pending', -- pending | approved | rejected | cancelled
  requested_by  VARCHAR(36) NOT NULL,
  decided_by    VARCHAR(36) NULL,
  decided_at    DATETIME(3) NULL,
  decision_note VARCHAR(300) NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_fdr_org (org_id, status, created_at),
  CONSTRAINT fk_p63_fdr_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 20. e-invoicing: what the government portal (IRP) returned
ALTER TABLE tax_invoices ADD COLUMN irn VARCHAR(64) NULL, ADD COLUMN irn_ack_no VARCHAR(30) NULL, ADD COLUMN irn_ack_at DATETIME(3) NULL,
  ADD COLUMN irn_signed_qr TEXT NULL, ADD COLUMN irn_recorded_by VARCHAR(36) NULL;

-- ---------------------------------------------------------------- 22. kit barcodes
ALTER TABLE inventory_items ADD COLUMN barcode VARCHAR(60) NULL, ADD UNIQUE KEY uq_inv_barcode (org_id, barcode);

-- ---------------------------------------------------------------- 23. face check-in on a shared tablet
CREATE TABLE hr_face_profiles (
  user_id     VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  file_id     VARCHAR(36) NOT NULL,
  pin_hash    VARCHAR(100) NOT NULL,
  consent_at  DATETIME(3) NOT NULL,
  created_by  VARCHAR(36) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_p63_hfp_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE hr_face_checks (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  user_id     VARCHAR(36) NOT NULL,
  device_id   VARCHAR(36) NULL,
  file_id     VARCHAR(36) NOT NULL,
  similarity  DECIMAL(5,2) NULL,
  result      VARCHAR(12) NOT NULL,                    -- matched | no_match | review | approved | rejected
  error       VARCHAR(300) NULL,
  at          DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  reviewed_by VARCHAR(36) NULL,
  reviewed_at DATETIME(3) NULL,
  KEY idx_hfc_org (org_id, result, at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 25. branch audit checklists
CREATE TABLE audit_templates (
  id         VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id     VARCHAR(36) NOT NULL,
  name       VARCHAR(120) NOT NULL,
  items      JSON NOT NULL,                            -- [{ key, label, weight, photo }]
  status     VARCHAR(12) NOT NULL DEFAULT 'active',
  created_by VARCHAR(36) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_p63_at_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE branch_audits (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  branch_id    VARCHAR(36) NOT NULL,
  template_id  VARCHAR(36) NOT NULL,
  month        CHAR(7) NOT NULL,
  auditor_id   VARCHAR(36) NOT NULL,
  answers      JSON NOT NULL,                          -- { key: { ok: bool, note, file_id } }
  score        DECIMAL(5,2) NULL,
  status       VARCHAR(12) NOT NULL DEFAULT 'draft',   -- draft | submitted
  submitted_at DATETIME(3) NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_ba (org_id, branch_id, template_id, month),
  CONSTRAINT fk_p63_ba_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 26. home page cards per person; 29. interface language
CREATE TABLE user_home_prefs (
  user_id    VARCHAR(36) NOT NULL PRIMARY KEY,
  cards      JSON NULL,                                -- ordered list of visible card keys
  ui_lang    VARCHAR(5) NULL,                          -- en | hi | te
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 28. data exports
CREATE TABLE data_exports (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  status       VARCHAR(12) NOT NULL DEFAULT 'running',  -- running | ready | failed
  file_id      VARCHAR(36) NULL,
  tables_count INT NULL,
  rows_count   INT NULL,
  size_bytes   BIGINT NULL,
  error        VARCHAR(300) NULL,
  requested_by VARCHAR(36) NOT NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  finished_at  DATETIME(3) NULL,
  KEY idx_dx_org (org_id, created_at),
  CONSTRAINT fk_p63_dx_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 30. public status page notices
CREATE TABLE status_notices (
  id         VARCHAR(36) NOT NULL PRIMARY KEY,
  title      VARCHAR(160) NOT NULL,
  body       VARCHAR(1000) NULL,
  level      VARCHAR(12) NOT NULL DEFAULT 'info',      -- info | degraded | outage | maintenance
  starts_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  resolved_at DATETIME(3) NULL,
  created_by VARCHAR(36) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- files kept by this phase: audit photos, face photos, data exports
ALTER TABLE files DROP CONSTRAINT chk_files_owner, ADD CONSTRAINT chk_files_owner CHECK (owner_type IS NULL OR owner_type IN ('material','assignment','submission','branding','portfolio','lms_lesson','lms_submission','demo_photo','highlight','class_log','hr_document','branch_audit','hr_face','data_export'));
