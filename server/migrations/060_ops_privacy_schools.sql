-- Phase 54: automatic database backups, children's data privacy, certificates and parent leads from school workshops,
-- school contracts (GST, payment links, renewal reminders), kits sent to workshops, trainer schedule and workshop pay,
-- and alerts for an organization's own admins. Additive, apart from allowing a certificate without a learner record
-- (workshop students are not learners). No existing rows are changed.

-- ------------------------------------------------------------------ 1. backups the app makes and checks itself
CREATE TABLE db_backups (
  id            BIGINT AUTO_INCREMENT PRIMARY KEY,
  kind          VARCHAR(8) NOT NULL DEFAULT 'auto',      -- auto | manual
  status        VARCHAR(10) NOT NULL DEFAULT 'running',  -- running | ok | failed
  file_name     VARCHAR(200) NULL,
  bytes         BIGINT NULL,
  rows_count    BIGINT NULL,
  tables_count  INT NULL,
  sha256        CHAR(64) NULL,
  encrypted     TINYINT(1) NOT NULL DEFAULT 0,
  local_path    VARCHAR(400) NULL,
  remote_key    VARCHAR(300) NULL,                       -- copy in the S3-compatible store, when one is set up
  verify_status VARCHAR(10) NULL,                        -- ok | failed: the file was read back in full and the row counts matched
  verified_at   DATETIME(3) NULL,
  verify_note   VARCHAR(500) NULL,
  error         VARCHAR(500) NULL,
  pruned_at     DATETIME(3) NULL,
  started_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  finished_at   DATETIME(3) NULL,
  KEY idx_backup_status (status, started_at)
);
ALTER TABLE saas_settings
  ADD COLUMN backup_enabled   TINYINT(1) NOT NULL DEFAULT 1,
  ADD COLUMN backup_hour      TINYINT NOT NULL DEFAULT 2,     -- hour of the day, India time
  ADD COLUMN backup_keep_days INT NOT NULL DEFAULT 30;

-- ------------------------------------------------------------------ 2. children's data (Digital Personal Data Protection Act)
INSERT INTO permissions (id, code, description) VALUES
  (UUID(), 'privacy:manage', 'Handle data requests from families: download a child''s data, erase it, see who looked at it');
INSERT INTO role_permissions (role_id, permission_id)
  SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'privacy:manage' WHERE r.code IN ('super_admin', 'org_admin')
  ON DUPLICATE KEY UPDATE role_id = r.id;
CREATE TABLE privacy_requests (
  id             VARCHAR(36) PRIMARY KEY,
  org_id         VARCHAR(36) NOT NULL,
  learner_id     VARCHAR(36) NULL,
  kind           VARCHAR(10) NOT NULL,                  -- export | erase | correct
  status         VARCHAR(10) NOT NULL DEFAULT 'open',   -- open | done | rejected
  source         VARCHAR(10) NOT NULL DEFAULT 'staff',  -- staff | parent
  requester_name VARCHAR(120) NULL,
  requester_phone VARCHAR(24) NULL,
  note           VARCHAR(1000) NULL,
  result_note    VARCHAR(1000) NULL,
  due_at         DATETIME(3) NOT NULL,
  done_at        DATETIME(3) NULL,
  done_by        VARCHAR(36) NULL,
  created_by     VARCHAR(36) NULL,
  created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_privacy_org (org_id, status, due_at)
);
CREATE TABLE data_access_log (
  id         BIGINT AUTO_INCREMENT PRIMARY KEY,
  org_id     VARCHAR(36) NOT NULL,
  user_id    VARCHAR(36) NULL,
  learner_id VARCHAR(36) NULL,
  action     VARCHAR(24) NOT NULL,                      -- view | export | data_download | erase
  detail     VARCHAR(300) NULL,
  ip         VARCHAR(64) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_dal_learner (org_id, learner_id, created_at),
  KEY idx_dal_org (org_id, created_at)
);
ALTER TABLE organizations
  ADD COLUMN retention_lead_months INT NULL,   -- enquiries that never joined: listed for review after this many months
  ADD COLUMN retention_left_years  INT NULL;   -- children who left: listed for review after this many years
ALTER TABLE learners ADD COLUMN erased_at DATETIME(3) NULL;

-- ------------------------------------------------------------------ 3 + 4. certificates for workshop students, parents' chats become leads
ALTER TABLE certificates
  MODIFY learner_id VARCHAR(36) NULL,
  ADD COLUMN workshop_id VARCHAR(36) NULL,
  ADD COLUMN workshop_student_id VARCHAR(36) NULL,
  ADD KEY idx_cert_workshop (workshop_id);
CREATE TABLE workshop_students (
  id             VARCHAR(36) PRIMARY KEY,
  org_id         VARCHAR(36) NOT NULL,
  workshop_id    VARCHAR(36) NOT NULL,
  full_name      VARCHAR(120) NOT NULL,
  class_name     VARCHAR(40) NULL,
  certificate_id VARCHAR(36) NULL,
  created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_ws_student (workshop_id, full_name, class_name),
  KEY idx_ws_students (org_id, workshop_id)
);
CREATE TABLE workshop_parent_chats (
  id           VARCHAR(36) PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  workshop_id  VARCHAR(36) NOT NULL,
  student_id   VARCHAR(36) NOT NULL,
  phone        VARCHAR(24) NOT NULL,
  lead_learner_id VARCHAR(36) NULL,
  offer_sent   TINYINT(1) NOT NULL DEFAULT 0,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_wpc (student_id, phone),
  KEY idx_wpc_workshop (org_id, workshop_id)
);
ALTER TABLE workshop_settings
  ADD COLUMN cert_design_id VARCHAR(36) NULL,
  ADD COLUMN parent_offer   VARCHAR(1000) NULL;      -- written by staff; sent when a parent messages from a certificate

-- ------------------------------------------------------------------ 5. yearly school contracts
ALTER TABLE demo_partners ADD COLUMN gstin VARCHAR(15) NULL;
ALTER TABLE partner_agreements
  ADD COLUMN workshop_id VARCHAR(36) NULL,
  ADD COLUMN renewal_stage INT NULL;                 -- the last reminder sent: 60, 30 or 7 days before the end
ALTER TABLE partner_invoices
  ADD COLUMN taxable_paise    BIGINT NULL,
  ADD COLUMN gst_rate         DECIMAL(5,2) NULL,
  ADD COLUMN cgst_paise       BIGINT NULL,
  ADD COLUMN sgst_paise       BIGINT NULL,
  ADD COLUMN igst_paise       BIGINT NULL,
  ADD COLUMN school_gstin     VARCHAR(15) NULL,
  ADD COLUMN provider_link_id VARCHAR(64) NULL,
  ADD COLUMN pay_url          VARCHAR(300) NULL,
  ADD COLUMN paid_via         VARCHAR(12) NULL,      -- razorpay (from the webhook) | manual
  ADD UNIQUE KEY uq_pinv_link (provider_link_id);

-- ------------------------------------------------------------------ 6. kits sent to workshops
ALTER TABLE inventory_moves ADD COLUMN workshop_id VARCHAR(36) NULL, ADD KEY idx_moves_workshop (workshop_id);
-- the existing kinds stay; kits sent to a school workshop, brought back, damaged or lost there are added
ALTER TABLE inventory_moves DROP CONSTRAINT chk_moves_kind;
ALTER TABLE inventory_moves ADD CONSTRAINT chk_moves_kind CHECK (kind IN ('receive','issue','return','adjust','transfer_out','transfer_in','to_workshop','from_workshop','damaged','lost'));
ALTER TABLE inventory_items ADD COLUMN low_notified_at DATETIME(3) NULL;

-- ------------------------------------------------------------------ 7. trainer schedule and workshop pay
CREATE TABLE trainer_unavailable (
  id         VARCHAR(36) PRIMARY KEY,
  org_id     VARCHAR(36) NOT NULL,
  user_id    VARCHAR(36) NOT NULL,
  from_date  DATE NOT NULL,
  to_date    DATE NOT NULL,
  reason     VARCHAR(200) NULL,
  created_by VARCHAR(36) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_tu (org_id, user_id, from_date)
);
ALTER TABLE teacher_rates ADD COLUMN workshop_fee_paise BIGINT NULL;
ALTER TABLE school_workshops ADD COLUMN trainer_travel_paise BIGINT NULL;
ALTER TABLE payroll_lines ADD COLUMN workshops INT NOT NULL DEFAULT 0, ADD COLUMN workshop_paise BIGINT NOT NULL DEFAULT 0;

-- ------------------------------------------------------------------ 8. alerts for an organization's own admins
CREATE TABLE org_alert_settings (
  org_id               VARCHAR(36) PRIMARY KEY,
  enabled              TINYINT(1) NOT NULL DEFAULT 1,
  user_ids             LONGTEXT NULL,               -- JSON array; empty means everyone with org admin rights
  whatsapp_template_id VARCHAR(36) NULL,            -- an approved template with one value: the alert text
  whatsapp_phones      VARCHAR(200) NULL,
  updated_by           VARCHAR(36) NULL,
  updated_at           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
);
CREATE TABLE org_alerts (
  id          BIGINT AUTO_INCREMENT PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  rule        VARCHAR(40) NOT NULL,
  status      VARCHAR(10) NOT NULL DEFAULT 'firing',
  detail      VARCHAR(500) NULL,
  fired_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  resolved_at DATETIME(3) NULL,
  KEY idx_org_alerts (org_id, status, rule)
);
