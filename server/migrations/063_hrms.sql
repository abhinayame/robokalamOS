-- Phase 56: HRMS SJ. The HR system built by the in-house team (employees, attendance, WFH, regularization, leave, documents, compliance,
-- tasks and time logs, announcements, holidays, shifts, payroll with admin confirmation, payslips, analytics, recognition and rewards),
-- moved inside Robokalam OS. Employees are the existing staff users (no second login): an HR profile is attached to a user.

-- ---------------------------------------------------------------- role and permissions
INSERT INTO roles (id, code, name, description) VALUES
  (UUID(), 'hr_manager', 'HR manager', 'Runs HRMS SJ: employees, attendance, leave, documents, payroll preparation, recognition')
  ON DUPLICATE KEY UPDATE name = VALUES(name);
INSERT INTO permissions (id, code, description) VALUES
  (UUID(), 'hr:self', 'Use HRMS SJ for yourself: check in, apply for leave, request documents, see your tasks and payslips'),
  (UUID(), 'hr:read', 'See every employee in HRMS SJ: attendance, leave, documents, payroll, analytics'),
  (UUID(), 'hr:manage', 'Run HRMS SJ: add employees, approve leave and requests, assign tasks, prepare payroll, settings'),
  (UUID(), 'hr:payroll_confirm', 'Confirm payroll that HR has sent and mark salaries as paid');
INSERT INTO role_permissions (role_id, permission_id)
  SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'hr:self'
   WHERE r.code IN ('super_admin','owner','org_admin','branch_admin','teacher','counsellor','accountant','marketing_manager','sales_manager','support_manager','agent','analyst','developer','hr_manager')
  ON DUPLICATE KEY UPDATE role_id = r.id;
INSERT INTO role_permissions (role_id, permission_id)
  SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN ('hr:read','hr:manage') WHERE r.code IN ('super_admin','owner','org_admin','hr_manager')
  ON DUPLICATE KEY UPDATE role_id = r.id;
INSERT INTO role_permissions (role_id, permission_id)
  SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'hr:payroll_confirm' WHERE r.code IN ('super_admin','owner','org_admin')
  ON DUPLICATE KEY UPDATE role_id = r.id;

-- ---------------------------------------------------------------- settings (one row per organization)
CREATE TABLE hr_settings (
  org_id                   VARCHAR(36) NOT NULL PRIMARY KEY,
  company_name             VARCHAR(160) NULL,
  company_email            VARCHAR(190) NULL,
  company_phone            VARCHAR(40) NULL,
  company_address          VARCHAR(400) NULL,
  company_website          VARCHAR(200) NULL,
  departments              JSON NULL,
  designations             JSON NULL,
  earned_leave_days        DECIMAL(5,1) NOT NULL DEFAULT 15,
  sick_leave_days          DECIMAL(5,1) NOT NULL DEFAULT 10,
  casual_leave_days        DECIMAL(5,1) NOT NULL DEFAULT 8,
  maternity_leave_days     DECIMAL(5,1) NOT NULL DEFAULT 182,
  wfh_needs_approval       BOOLEAN NOT NULL DEFAULT FALSE,
  pf_percent               DECIMAL(5,2) NOT NULL DEFAULT 12.00,
  pf_wage_cap_paise        BIGINT NULL DEFAULT 1500000,           -- PF on basic up to ₹15,000 unless NULL
  tds_slabs                JSON NULL,                             -- [{upto: rupees|null, rate: percent}], editable; an estimate only
  tds_rebate_upto_paise    BIGINT NOT NULL DEFAULT 120000000,     -- no tax when yearly taxable income is up to this
  tds_standard_deduction_paise BIGINT NOT NULL DEFAULT 7500000,
  recognition_allowance    INT NOT NULL DEFAULT 100,              -- points each employee may give per month
  recognition_approval_over INT NOT NULL DEFAULT 50,              -- gifts above this many points wait for HR
  updated_at               DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_hrset_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- employees (an HR profile on a staff user)
CREATE TABLE hr_employees (
  id                  VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id              VARCHAR(36) NOT NULL,
  user_id             VARCHAR(36) NOT NULL,
  employee_code       VARCHAR(30) NOT NULL,
  department          VARCHAR(80) NULL,
  designation         VARCHAR(80) NULL,
  join_date           DATE NULL,
  reporting_manager_id VARCHAR(36) NULL,                          -- a user
  phone               VARCHAR(20) NULL,
  address             VARCHAR(400) NULL,
  emergency_contact   VARCHAR(200) NULL,
  status              VARCHAR(10) NOT NULL DEFAULT 'active',
  exit_date           DATE NULL,
  basic_paise         BIGINT NOT NULL DEFAULT 0,
  hra_paise           BIGINT NOT NULL DEFAULT 0,
  allowances_paise    BIGINT NOT NULL DEFAULT 0,
  pf_applicable       BOOLEAN NOT NULL DEFAULT TRUE,
  shift_name          VARCHAR(40) NOT NULL DEFAULT 'General',
  shift_start         TIME NOT NULL DEFAULT '09:00:00',
  shift_end           TIME NOT NULL DEFAULT '18:00:00',
  grace_minutes       INT NOT NULL DEFAULT 15,
  week_offs           VARCHAR(20) NOT NULL DEFAULT '0,6',         -- 0 = Sunday ... 6 = Saturday
  created_at          DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at          DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_hremp_user (org_id, user_id),
  UNIQUE KEY uq_hremp_code (org_id, employee_code),
  KEY idx_hremp_dept (org_id, department),
  CONSTRAINT fk_hremp_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hremp_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_hremp_status CHECK (status IN ('active','inactive','exited'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- attendance: one row per check-in session
CREATE TABLE hr_attendance (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  user_id       VARCHAR(36) NOT NULL,
  work_date     DATE NOT NULL,
  kind          VARCHAR(6) NOT NULL DEFAULT 'office',
  check_in_at   DATETIME(3) NOT NULL,
  check_out_at  DATETIME(3) NULL,
  minutes       INT NULL,
  source        VARCHAR(12) NOT NULL DEFAULT 'self',
  note          VARCHAR(300) NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hratt_user (org_id, user_id, work_date),
  KEY idx_hratt_date (org_id, work_date),
  CONSTRAINT fk_hratt_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hratt_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_hratt_kind CHECK (kind IN ('office','wfh')),
  CONSTRAINT chk_hratt_source CHECK (source IN ('self','regularized','hr'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- WFH requests and attendance corrections share the approval flow
CREATE TABLE hr_requests (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  user_id       VARCHAR(36) NOT NULL,
  kind          VARCHAR(14) NOT NULL,                              -- wfh | regularization
  work_date     DATE NOT NULL,
  check_in      TIME NULL,
  check_out     TIME NULL,
  reason        VARCHAR(500) NOT NULL,
  status        VARCHAR(10) NOT NULL DEFAULT 'pending',
  decided_by    VARCHAR(36) NULL,
  decided_at    DATETIME(3) NULL,
  decision_note VARCHAR(300) NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrreq (org_id, status, kind),
  KEY idx_hrreq_user (org_id, user_id, created_at),
  CONSTRAINT fk_hrreq_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrreq_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_hrreq_kind CHECK (kind IN ('wfh','regularization')),
  CONSTRAINT chk_hrreq_status CHECK (status IN ('pending','approved','rejected','cancelled'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- leave
CREATE TABLE hr_leaves (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  user_id       VARCHAR(36) NOT NULL,
  leave_type    VARCHAR(10) NOT NULL,
  from_date     DATE NOT NULL,
  to_date       DATE NOT NULL,
  half_day      BOOLEAN NOT NULL DEFAULT FALSE,
  days          DECIMAL(5,1) NOT NULL,
  reason        VARCHAR(500) NOT NULL,
  status        VARCHAR(10) NOT NULL DEFAULT 'pending',
  decided_by    VARCHAR(36) NULL,
  decided_at    DATETIME(3) NULL,
  decision_note VARCHAR(300) NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrleave_user (org_id, user_id, from_date),
  KEY idx_hrleave_status (org_id, status),
  CONSTRAINT fk_hrleave_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrleave_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_hrleave_type CHECK (leave_type IN ('earned','sick','casual','maternity','unpaid')),
  CONSTRAINT chk_hrleave_status CHECK (status IN ('pending','approved','rejected','cancelled')),
  CONSTRAINT chk_hrleave_dates CHECK (to_date >= from_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE hr_leave_balances (
  org_id      VARCHAR(36) NOT NULL,
  user_id     VARCHAR(36) NOT NULL,
  year        SMALLINT NOT NULL,
  leave_type  VARCHAR(10) NOT NULL,
  allotted    DECIMAL(5,1) NOT NULL,
  used        DECIMAL(5,1) NOT NULL DEFAULT 0,
  PRIMARY KEY (org_id, user_id, year, leave_type),
  CONSTRAINT fk_hrbal_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrbal_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE hr_holidays (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  holiday_on  DATE NOT NULL,
  name        VARCHAR(120) NOT NULL,
  kind        VARCHAR(10) NOT NULL DEFAULT 'national',
  UNIQUE KEY uq_hrhol (org_id, holiday_on),
  CONSTRAINT fk_hrhol_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_hrhol_kind CHECK (kind IN ('national','festival','optional','company'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- documents
ALTER TABLE files DROP CONSTRAINT chk_files_owner, ADD CONSTRAINT chk_files_owner CHECK (owner_type IS NULL OR owner_type IN ('material','assignment','submission','branding','portfolio','lms_lesson','lms_submission','demo_photo','highlight','class_log','hr_document'));

CREATE TABLE hr_doc_requests (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  user_id       VARCHAR(36) NOT NULL,
  doc_type      VARCHAR(60) NOT NULL,
  reason        VARCHAR(500) NULL,
  status        VARCHAR(10) NOT NULL DEFAULT 'pending',
  file_id       VARCHAR(36) NULL,                                  -- the letter HR issues
  decided_by    VARCHAR(36) NULL,
  decided_at    DATETIME(3) NULL,
  decision_note VARCHAR(300) NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrdocreq (org_id, status),
  CONSTRAINT fk_hrdocreq_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrdocreq_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_hrdocreq_status CHECK (status IN ('pending','approved','issued','rejected'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE hr_documents (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  user_id     VARCHAR(36) NOT NULL,
  category    VARCHAR(40) NOT NULL,
  file_id     VARCHAR(36) NOT NULL,
  uploaded_by VARCHAR(36) NOT NULL,
  expires_on  DATE NULL,                                           -- compliance papers (passport, visa, licence...)
  is_compliance BOOLEAN NOT NULL DEFAULT FALSE,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrdoc_user (org_id, user_id),
  KEY idx_hrdoc_exp (org_id, is_compliance, expires_on),
  CONSTRAINT fk_hrdoc_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrdoc_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_hrdoc_file FOREIGN KEY (file_id) REFERENCES files(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- tasks and time logs
CREATE TABLE hr_tasks (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  user_id       VARCHAR(36) NOT NULL,                              -- whose task
  title         VARCHAR(200) NOT NULL,
  detail        VARCHAR(1000) NULL,
  assigned_by   VARCHAR(36) NULL,                                  -- NULL: the employee added it
  due_date      DATE NULL,
  priority      VARCHAR(6) NOT NULL DEFAULT 'medium',
  status        VARCHAR(12) NOT NULL DEFAULT 'pending',
  completed_at  DATETIME(3) NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrtask_user (org_id, user_id, status),
  CONSTRAINT fk_hrtask_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrtask_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_hrtask_pri CHECK (priority IN ('low','medium','high')),
  CONSTRAINT chk_hrtask_status CHECK (status IN ('pending','in_progress','completed'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE hr_time_logs (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  user_id     VARCHAR(36) NOT NULL,
  task_id     VARCHAR(36) NULL,
  work_date   DATE NOT NULL,
  minutes     INT NOT NULL,
  note        VARCHAR(300) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrtime_user (org_id, user_id, work_date),
  CONSTRAINT fk_hrtime_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrtime_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_hrtime_min CHECK (minutes > 0 AND minutes <= 1440)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- announcements
CREATE TABLE hr_announcements (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  title       VARCHAR(160) NOT NULL,
  message     TEXT NOT NULL,
  department  VARCHAR(80) NULL,                                    -- NULL: everyone
  priority    VARCHAR(6) NOT NULL DEFAULT 'medium',
  tag         VARCHAR(40) NULL,
  posted_by   VARCHAR(36) NOT NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrann (org_id, created_at),
  CONSTRAINT fk_hrann_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_hrann_pri CHECK (priority IN ('low','medium','high'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- payroll: HR prepares, sends, an owner/admin confirms paid
CREATE TABLE hr_payroll (
  id               VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id           VARCHAR(36) NOT NULL,
  user_id          VARCHAR(36) NOT NULL,
  pay_month        CHAR(7) NOT NULL,                               -- YYYY-MM
  basic_paise      BIGINT NOT NULL,
  hra_paise        BIGINT NOT NULL,
  allowances_paise BIGINT NOT NULL,
  gross_paise      BIGINT NOT NULL,
  pf_paise         BIGINT NOT NULL,
  tds_paise        BIGINT NOT NULL,
  other_deduction_paise BIGINT NOT NULL DEFAULT 0,
  lop_paise        BIGINT NOT NULL,
  working_days     DECIMAL(5,1) NOT NULL,
  present_days     DECIMAL(5,1) NOT NULL,
  paid_leave_days  DECIMAL(5,1) NOT NULL,
  lop_days         DECIMAL(5,1) NOT NULL,
  net_paise        BIGINT NOT NULL,
  note             VARCHAR(300) NULL,
  status           VARCHAR(10) NOT NULL DEFAULT 'draft',
  generated_by     VARCHAR(36) NOT NULL,
  generated_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  submitted_by     VARCHAR(36) NULL,
  submitted_at     DATETIME(3) NULL,
  paid_by          VARCHAR(36) NULL,
  paid_at          DATETIME(3) NULL,
  payment_ref      VARCHAR(80) NULL,
  UNIQUE KEY uq_hrpay (org_id, user_id, pay_month),
  KEY idx_hrpay_month (org_id, pay_month, status),
  CONSTRAINT fk_hrpay_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrpay_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_hrpay_status CHECK (status IN ('draft','submitted','paid'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- recognition and rewards
CREATE TABLE hr_wallets (
  org_id           VARCHAR(36) NOT NULL,
  user_id          VARCHAR(36) NOT NULL,
  balance          INT NOT NULL DEFAULT 0,                          -- points received, to spend on rewards
  allowance_month  CHAR(7) NOT NULL,
  allowance_left   INT NOT NULL,                                    -- points still to give this month
  PRIMARY KEY (org_id, user_id),
  CONSTRAINT fk_hrwal_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrwal_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_hrwal CHECK (balance >= 0 AND allowance_left >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE hr_recognitions (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  sender_id    VARCHAR(36) NOT NULL,
  receiver_id  VARCHAR(36) NOT NULL,
  reason       VARCHAR(500) NOT NULL,
  value_tag    VARCHAR(40) NULL,
  points       INT NOT NULL,
  status       VARCHAR(10) NOT NULL DEFAULT 'approved',
  decided_by   VARCHAR(36) NULL,
  decided_at   DATETIME(3) NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrrec (org_id, status, created_at),
  KEY idx_hrrec_pair (org_id, sender_id, receiver_id, created_at),
  CONSTRAINT fk_hrrec_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrrec_sender FOREIGN KEY (sender_id) REFERENCES users(id),
  CONSTRAINT fk_hrrec_receiver FOREIGN KEY (receiver_id) REFERENCES users(id),
  CONSTRAINT chk_hrrec_status CHECK (status IN ('pending','approved','rejected')),
  CONSTRAINT chk_hrrec_points CHECK (points > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE hr_rewards (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  name        VARCHAR(120) NOT NULL,
  description VARCHAR(300) NULL,
  point_cost  INT NOT NULL,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_hrrw_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_hrrw_cost CHECK (point_cost > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE hr_redemptions (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  user_id     VARCHAR(36) NOT NULL,
  reward_id   VARCHAR(36) NOT NULL,
  points_used INT NOT NULL,
  status      VARCHAR(10) NOT NULL DEFAULT 'pending',
  decided_by  VARCHAR(36) NULL,
  decided_at  DATETIME(3) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrred (org_id, status),
  CONSTRAINT fk_hrred_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrred_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_hrred_reward FOREIGN KEY (reward_id) REFERENCES hr_rewards(id),
  CONSTRAINT chk_hrred_status CHECK (status IN ('pending','fulfilled','rejected'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- activity: everything that happens to an employee, in one timeline
CREATE TABLE hr_activity (
  id          BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  user_id     VARCHAR(36) NOT NULL,                                -- the employee it is about
  actor_id    VARCHAR(36) NULL,                                    -- who did it
  action      VARCHAR(40) NOT NULL,
  detail      VARCHAR(500) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hract_user (org_id, user_id, created_at),
  KEY idx_hract_org (org_id, created_at),
  CONSTRAINT fk_hract_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
