-- Phase 57: HRMS SJ extras. Geofenced check-in, bank payment file, professional tax and ESI, final settlement, expense claims,
-- comp-off and overtime, onboarding checklists, reviews and goals, hiring, letter templates with signing, salary advances,
-- payslip e-mails with the PDF attached, WhatsApp alerts for staff (approved templates, opted-in staff only), an HR helpdesk,
-- and attendance machines. Staff training reuses the existing courses (lms_enrollments with user_id); the org chart reuses
-- hr_employees.reporting_manager_id. No existing record is changed.

-- ---------------------------------------------------------------- settings
ALTER TABLE hr_settings
  ADD COLUMN geofence_mode            VARCHAR(8)   NOT NULL DEFAULT 'off',   -- off | warn | enforce (office check-in only)
  ADD COLUMN pt_enabled               BOOLEAN      NOT NULL DEFAULT FALSE,
  ADD COLUMN pt_slabs                 JSON         NULL,                     -- [{upto: monthly gross in rupees or null, amount: rupees}]
  ADD COLUMN pt_february_amount_paise BIGINT       NULL,                     -- some states take a different amount in February
  ADD COLUMN esi_enabled              BOOLEAN      NOT NULL DEFAULT FALSE,
  ADD COLUMN esi_employee_percent     DECIMAL(5,2) NOT NULL DEFAULT 0.75,
  ADD COLUMN esi_employer_percent     DECIMAL(5,2) NOT NULL DEFAULT 3.25,
  ADD COLUMN esi_wage_limit_paise     BIGINT       NOT NULL DEFAULT 2100000,
  ADD COLUMN bank_file_columns        JSON         NULL,                     -- column order of the bank payment file
  ADD COLUMN encash_divisor           INT          NOT NULL DEFAULT 30,      -- leave encashment: basic / this many days per day
  ADD COLUMN comp_off_expiry_days     INT          NOT NULL DEFAULT 60,
  ADD COLUMN ot_enabled               BOOLEAN      NOT NULL DEFAULT FALSE,
  ADD COLUMN ot_multiplier            DECIMAL(4,2) NOT NULL DEFAULT 1.00,
  ADD COLUMN payslip_email            BOOLEAN      NOT NULL DEFAULT FALSE,
  ADD COLUMN wa_alerts                JSON         NULL,                     -- {leave_decided|payslip_ready|task_assigned: whatsapp_templates.id}
  ADD CONSTRAINT chk_hrset_geo CHECK (geofence_mode IN ('off','warn','enforce')),
  ADD CONSTRAINT chk_hrset_div CHECK (encash_divisor BETWEEN 1 AND 31);

-- ---------------------------------------------------------------- employees: bank, attendance machine id, WhatsApp consent
ALTER TABLE hr_employees
  ADD COLUMN bank_account_name VARCHAR(120) NULL,
  ADD COLUMN bank_account_no   VARCHAR(34)  NULL,
  ADD COLUMN bank_ifsc         VARCHAR(11)  NULL,
  ADD COLUMN device_user_id    VARCHAR(40)  NULL,                -- the number the attendance machine uses for this person
  ADD COLUMN wa_phone          VARCHAR(16)  NULL,                -- +91...
  ADD COLUMN wa_opt_in_at      DATETIME(3)  NULL,                -- the employee agreed to HR alerts on WhatsApp
  ADD UNIQUE KEY uq_hremp_device (org_id, device_user_id);

-- ---------------------------------------------------------------- 1. work locations (offices, schools) and 17. attendance machines
CREATE TABLE hr_locations (
  id         VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id     VARCHAR(36) NOT NULL,
  name       VARCHAR(120) NOT NULL,
  lat        DECIMAL(9,6) NOT NULL,
  lng        DECIMAL(9,6) NOT NULL,
  radius_m   INT NOT NULL DEFAULT 200,
  active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrloc (org_id, active),
  CONSTRAINT fk_hrloc_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_hrloc_r CHECK (radius_m BETWEEN 20 AND 5000)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE hr_devices (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  name         VARCHAR(120) NOT NULL,
  location_id  VARCHAR(36) NULL,
  key_hash     CHAR(64) NOT NULL,
  key_hint     VARCHAR(8) NOT NULL,
  active       BOOLEAN NOT NULL DEFAULT TRUE,
  last_seen_at DATETIME(3) NULL,
  created_by   VARCHAR(36) NOT NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_hrdev_key (key_hash),
  KEY idx_hrdev (org_id),
  CONSTRAINT fk_hrdev_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE hr_device_punches (
  id         VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id     VARCHAR(36) NOT NULL,
  user_id    VARCHAR(36) NOT NULL,
  device_id  VARCHAR(36) NULL,                                   -- NULL: imported from a file
  punched_at DATETIME(3) NOT NULL,
  work_date  DATE NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_hrpunch (org_id, user_id, punched_at),
  KEY idx_hrpunch_day (org_id, user_id, work_date),
  CONSTRAINT fk_hrpunch_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrpunch_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE hr_attendance
  ADD COLUMN lat         DECIMAL(9,6) NULL,
  ADD COLUMN lng         DECIMAL(9,6) NULL,
  ADD COLUMN accuracy_m  INT NULL,
  ADD COLUMN location_id VARCHAR(36) NULL,
  ADD COLUMN distance_m  INT NULL,
  ADD COLUMN device_id   VARCHAR(36) NULL,
  DROP CONSTRAINT chk_hratt_source,
  ADD CONSTRAINT chk_hratt_source CHECK (source IN ('self','regularized','hr','device'));

-- ---------------------------------------------------------------- 6. comp-off and overtime
ALTER TABLE hr_requests
  ADD COLUMN minutes INT NULL,                                   -- overtime claimed
  ADD COLUMN days    DECIMAL(3,1) NULL,                          -- comp-off: 1 or 0.5
  DROP CONSTRAINT chk_hrreq_kind,
  ADD CONSTRAINT chk_hrreq_kind CHECK (kind IN ('wfh','regularization','comp_off','overtime'));
ALTER TABLE hr_leaves DROP CONSTRAINT chk_hrleave_type,
  ADD CONSTRAINT chk_hrleave_type CHECK (leave_type IN ('earned','sick','casual','maternity','unpaid','comp_off'));

CREATE TABLE hr_comp_offs (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  user_id     VARCHAR(36) NOT NULL,
  request_id  VARCHAR(36) NULL,
  worked_on   DATE NOT NULL,
  days        DECIMAL(3,1) NOT NULL,
  expires_on  DATE NOT NULL,
  status      VARCHAR(10) NOT NULL DEFAULT 'available',
  leave_id    VARCHAR(36) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrco (org_id, user_id, status, expires_on),
  CONSTRAINT fk_hrco_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrco_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_hrco_status CHECK (status IN ('available','used')),
  CONSTRAINT chk_hrco_days CHECK (days > 0 AND days <= 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- payroll additions (3, 5, 6, 13, 14)
ALTER TABLE hr_payroll
  ADD COLUMN pt_paise            BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN esi_paise           BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN esi_employer_paise  BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN advance_paise       BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN reimbursement_paise BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN ot_minutes          INT    NOT NULL DEFAULT 0,
  ADD COLUMN ot_paise            BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN payslip_file_id     VARCHAR(36) NULL;

-- ---------------------------------------------------------------- 5. expense claims
CREATE TABLE hr_claims (
  id              VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id          VARCHAR(36) NOT NULL,
  user_id         VARCHAR(36) NOT NULL,
  category        VARCHAR(16) NOT NULL,
  amount_paise    BIGINT NOT NULL,
  spent_on        DATE NOT NULL,
  description     VARCHAR(500) NOT NULL,
  receipt_file_id VARCHAR(36) NULL,
  status          VARCHAR(10) NOT NULL DEFAULT 'pending',
  decided_by      VARCHAR(36) NULL,
  decided_at      DATETIME(3) NULL,
  decision_note   VARCHAR(300) NULL,
  payroll_id      VARCHAR(36) NULL,                              -- the salary row that paid it back
  expense_id      VARCHAR(36) NULL,                              -- the org_expenses row written when it was paid
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrclaim (org_id, status),
  KEY idx_hrclaim_user (org_id, user_id, created_at),
  CONSTRAINT fk_hrclaim_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrclaim_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_hrclaim_cat CHECK (category IN ('travel','kits','food','phone','stationery','other')),
  CONSTRAINT chk_hrclaim_status CHECK (status IN ('pending','approved','rejected','paid','cancelled')),
  CONSTRAINT chk_hrclaim_amount CHECK (amount_paise > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 13. salary advances and loans
CREATE TABLE hr_advances (
  id                VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id            VARCHAR(36) NOT NULL,
  user_id           VARCHAR(36) NOT NULL,
  amount_paise      BIGINT NOT NULL,
  instalment_paise  BIGINT NOT NULL,
  recovered_paise   BIGINT NOT NULL DEFAULT 0,
  given_on          DATE NOT NULL,
  start_month       CHAR(7) NOT NULL,                            -- first salary to recover from
  payment_ref       VARCHAR(80) NULL,
  note              VARCHAR(300) NULL,
  status            VARCHAR(8) NOT NULL DEFAULT 'active',
  created_by        VARCHAR(36) NOT NULL,
  created_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hradv (org_id, user_id, status),
  CONSTRAINT fk_hradv_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hradv_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_hradv_status CHECK (status IN ('active','closed')),
  CONSTRAINT chk_hradv_amt CHECK (amount_paise > 0 AND instalment_paise > 0 AND recovered_paise >= 0 AND recovered_paise <= amount_paise)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE hr_advance_recoveries (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  advance_id   VARCHAR(36) NOT NULL,
  payroll_id   VARCHAR(36) NULL,
  settlement_id VARCHAR(36) NULL,
  amount_paise BIGINT NOT NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hradvrec (advance_id),
  CONSTRAINT fk_hradvrec_adv FOREIGN KEY (advance_id) REFERENCES hr_advances(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 4. final settlement
CREATE TABLE hr_settlements (
  id                   VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id               VARCHAR(36) NOT NULL,
  user_id              VARCHAR(36) NOT NULL,
  exit_date            DATE NOT NULL,
  salary_days          DECIMAL(5,1) NOT NULL DEFAULT 0,
  salary_paise         BIGINT NOT NULL DEFAULT 0,          -- unpaid salary of the exit month up to the exit date
  encash_days          DECIMAL(5,1) NOT NULL DEFAULT 0,
  encash_paise         BIGINT NOT NULL DEFAULT 0,
  gratuity_paise       BIGINT NOT NULL DEFAULT 0,
  claims_paise         BIGINT NOT NULL DEFAULT 0,
  other_add_paise      BIGINT NOT NULL DEFAULT 0,
  advance_paise        BIGINT NOT NULL DEFAULT 0,
  notice_recovery_paise BIGINT NOT NULL DEFAULT 0,
  other_deduct_paise   BIGINT NOT NULL DEFAULT 0,
  net_paise            BIGINT NOT NULL DEFAULT 0,          -- may be negative: the employee owes the organization
  note                 VARCHAR(500) NULL,
  status               VARCHAR(10) NOT NULL DEFAULT 'draft',
  approved_by          VARCHAR(36) NULL,
  approved_at          DATETIME(3) NULL,
  paid_at              DATETIME(3) NULL,
  payment_ref          VARCHAR(80) NULL,
  letter_id            VARCHAR(36) NULL,
  created_by           VARCHAR(36) NOT NULL,
  created_at           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_hrset_user (org_id, user_id),
  CONSTRAINT fk_hrsetl_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrsetl_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_hrsetl_status CHECK (status IN ('draft','approved','paid'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 7. onboarding and exit checklists
CREATE TABLE hr_checklist_templates (
  id         VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id     VARCHAR(36) NOT NULL,
  kind       VARCHAR(10) NOT NULL,                     -- onboarding | exit
  name       VARCHAR(120) NOT NULL,
  items      JSON NOT NULL,                            -- [{title, owner: hr|employee|manager, due_days}]
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrclt (org_id, kind),
  CONSTRAINT fk_hrclt_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_hrclt_kind CHECK (kind IN ('onboarding','exit'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE hr_checklist_items (
  id         VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id     VARCHAR(36) NOT NULL,
  user_id    VARCHAR(36) NOT NULL,                     -- the employee the checklist is for
  kind       VARCHAR(10) NOT NULL,
  title      VARCHAR(200) NOT NULL,
  owner      VARCHAR(10) NOT NULL,
  position   INT NOT NULL DEFAULT 0,
  due_on     DATE NULL,
  done_at    DATETIME(3) NULL,
  done_by    VARCHAR(36) NULL,
  note       VARCHAR(300) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrcli (org_id, user_id, kind),
  KEY idx_hrcli_due (org_id, done_at, due_on),
  CONSTRAINT fk_hrcli_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrcli_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_hrcli_kind CHECK (kind IN ('onboarding','exit')),
  CONSTRAINT chk_hrcli_owner CHECK (owner IN ('hr','employee','manager'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 8. reviews and goals
CREATE TABLE hr_review_cycles (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  name        VARCHAR(120) NOT NULL,
  period_from DATE NOT NULL,
  period_to   DATE NOT NULL,
  status      VARCHAR(8) NOT NULL DEFAULT 'open',
  created_by  VARCHAR(36) NOT NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrcyc (org_id, status),
  CONSTRAINT fk_hrcyc_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_hrcyc_status CHECK (status IN ('open','closed')),
  CONSTRAINT chk_hrcyc_dates CHECK (period_to >= period_from)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE hr_goals (
  id         VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id     VARCHAR(36) NOT NULL,
  cycle_id   VARCHAR(36) NOT NULL,
  user_id    VARCHAR(36) NOT NULL,
  title      VARCHAR(200) NOT NULL,
  target     VARCHAR(300) NULL,
  weight     INT NOT NULL DEFAULT 1,
  progress   INT NOT NULL DEFAULT 0,
  created_by VARCHAR(36) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_hrgoal (org_id, cycle_id, user_id),
  CONSTRAINT fk_hrgoal_cycle FOREIGN KEY (cycle_id) REFERENCES hr_review_cycles(id),
  CONSTRAINT fk_hrgoal_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_hrgoal CHECK (progress BETWEEN 0 AND 100 AND weight BETWEEN 1 AND 10)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE hr_reviews (
  id             VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id         VARCHAR(36) NOT NULL,
  cycle_id       VARCHAR(36) NOT NULL,
  user_id        VARCHAR(36) NOT NULL,
  reviewer_id    VARCHAR(36) NULL,                      -- the reporting manager at the time, else HR
  self_rating    TINYINT NULL,
  self_note      VARCHAR(2000) NULL,
  self_at        DATETIME(3) NULL,
  manager_rating TINYINT NULL,
  manager_note   VARCHAR(2000) NULL,
  manager_at     DATETIME(3) NULL,
  meeting_on     DATE NULL,
  meeting_note   VARCHAR(2000) NULL,
  final_rating   TINYINT NULL,
  status         VARCHAR(10) NOT NULL DEFAULT 'self',     -- self -> manager -> meeting -> done
  updated_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_hrrev (cycle_id, user_id),
  CONSTRAINT fk_hrrev_cycle FOREIGN KEY (cycle_id) REFERENCES hr_review_cycles(id),
  CONSTRAINT fk_hrrev_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_hrrev_status CHECK (status IN ('self','manager','meeting','done')),
  CONSTRAINT chk_hrrev_r CHECK ((self_rating IS NULL OR self_rating BETWEEN 1 AND 5) AND (manager_rating IS NULL OR manager_rating BETWEEN 1 AND 5) AND (final_rating IS NULL OR final_rating BETWEEN 1 AND 5))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 10. hiring
CREATE TABLE hr_jobs (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  title       VARCHAR(120) NOT NULL,
  department  VARCHAR(80) NULL,
  location    VARCHAR(120) NULL,
  openings    INT NOT NULL DEFAULT 1,
  description VARCHAR(4000) NULL,
  status      VARCHAR(8) NOT NULL DEFAULT 'open',
  created_by  VARCHAR(36) NOT NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrjob (org_id, status),
  CONSTRAINT fk_hrjob_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_hrjob_status CHECK (status IN ('open','on_hold','closed'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE hr_candidates (
  id             VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id         VARCHAR(36) NOT NULL,
  job_id         VARCHAR(36) NOT NULL,
  full_name      VARCHAR(120) NOT NULL,
  email          VARCHAR(200) NULL,
  phone          VARCHAR(20) NULL,
  source         VARCHAR(40) NULL,
  stage          VARCHAR(10) NOT NULL DEFAULT 'applied',
  resume_file_id VARCHAR(36) NULL,
  notes          VARCHAR(2000) NULL,
  offer_basic_paise BIGINT NULL,
  offer_hra_paise   BIGINT NULL,
  offer_allow_paise BIGINT NULL,
  offer_join_date   DATE NULL,
  hired_user_id  VARCHAR(36) NULL,
  rejected_reason VARCHAR(300) NULL,
  created_by     VARCHAR(36) NOT NULL,
  created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_hrcand (org_id, job_id, stage),
  CONSTRAINT fk_hrcand_job FOREIGN KEY (job_id) REFERENCES hr_jobs(id),
  CONSTRAINT chk_hrcand_stage CHECK (stage IN ('applied','screening','interview','offer','hired','rejected','withdrawn'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE hr_interviews (
  id             VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id         VARCHAR(36) NOT NULL,
  candidate_id   VARCHAR(36) NOT NULL,
  scheduled_at   DATETIME(3) NOT NULL,
  mode           VARCHAR(10) NOT NULL DEFAULT 'in_person',
  interviewer_id VARCHAR(36) NULL,
  rating         TINYINT NULL,
  feedback       VARCHAR(2000) NULL,
  result         VARCHAR(8) NULL,                         -- pass | fail | hold
  created_by     VARCHAR(36) NOT NULL,
  created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrint (org_id, candidate_id),
  CONSTRAINT fk_hrint_cand FOREIGN KEY (candidate_id) REFERENCES hr_candidates(id),
  CONSTRAINT chk_hrint_mode CHECK (mode IN ('in_person','phone','video')),
  CONSTRAINT chk_hrint_result CHECK (result IS NULL OR result IN ('pass','fail','hold')),
  CONSTRAINT chk_hrint_rating CHECK (rating IS NULL OR rating BETWEEN 1 AND 5)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 12. letter templates, letters and signing
CREATE TABLE hr_letter_templates (
  id         VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id     VARCHAR(36) NOT NULL,
  kind       VARCHAR(20) NOT NULL,
  name       VARCHAR(120) NOT NULL,
  body       TEXT NOT NULL,                            -- with {{placeholders}}
  needs_signature BOOLEAN NOT NULL DEFAULT FALSE,
  active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_hrlt (org_id, kind),
  CONSTRAINT fk_hrlt_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_hrlt_kind CHECK (kind IN ('offer','appointment','salary_certificate','experience','relieving','address_proof','increment','other'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE hr_letters (
  id              VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id          VARCHAR(36) NOT NULL,
  user_id         VARCHAR(36) NULL,                    -- an employee ...
  candidate_id    VARCHAR(36) NULL,                    -- ... or a candidate (offer letter)
  template_id     VARCHAR(36) NULL,
  kind            VARCHAR(20) NOT NULL,
  title           VARCHAR(160) NOT NULL,
  body            TEXT NOT NULL,                       -- frozen when issued
  body_sha256     CHAR(64) NOT NULL,
  needs_signature BOOLEAN NOT NULL DEFAULT FALSE,
  status          VARCHAR(10) NOT NULL DEFAULT 'issued', -- issued | signed | declined | withdrawn
  sign_token_hash CHAR(64) NULL,                       -- candidates sign through a link
  sign_expires_at DATETIME(3) NULL,
  signed_name     VARCHAR(120) NULL,
  signed_at       DATETIME(3) NULL,
  signed_ip       VARCHAR(64) NULL,
  signed_ua       VARCHAR(300) NULL,
  file_id         VARCHAR(36) NULL,                    -- the PDF (signed copy once signed)
  doc_request_id  VARCHAR(36) NULL,
  created_by      VARCHAR(36) NOT NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_hrletter_token (sign_token_hash),
  KEY idx_hrletter_user (org_id, user_id),
  KEY idx_hrletter_cand (org_id, candidate_id),
  CONSTRAINT fk_hrletter_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_hrletter_who CHECK ((user_id IS NULL) <> (candidate_id IS NULL)),
  CONSTRAINT chk_hrletter_status CHECK (status IN ('issued','signed','declined','withdrawn'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE hr_sign_codes (
  id         VARCHAR(36) NOT NULL PRIMARY KEY,
  letter_id  VARCHAR(36) NOT NULL,
  code_hash  CHAR(64) NOT NULL,
  attempts   INT NOT NULL DEFAULT 0,
  expires_at DATETIME(3) NOT NULL,
  used_at    DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrsc (letter_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 16. HR helpdesk
CREATE TABLE hr_tickets (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  user_id      VARCHAR(36) NOT NULL,
  category     VARCHAR(12) NOT NULL,
  subject      VARCHAR(160) NOT NULL,
  confidential BOOLEAN NOT NULL DEFAULT FALSE,           -- visible only to the person and the owner
  status       VARCHAR(12) NOT NULL DEFAULT 'open',
  priority     VARCHAR(6) NOT NULL DEFAULT 'normal',
  assigned_to  VARCHAR(36) NULL,
  resolved_at  DATETIME(3) NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_hrtk (org_id, status),
  KEY idx_hrtk_user (org_id, user_id),
  CONSTRAINT fk_hrtk_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrtk_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_hrtk_cat CHECK (category IN ('payroll','leave','it','facilities','documents','harassment','other')),
  CONSTRAINT chk_hrtk_status CHECK (status IN ('open','in_progress','resolved','closed')),
  CONSTRAINT chk_hrtk_pri CHECK (priority IN ('low','normal','high'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE hr_ticket_messages (
  id         VARCHAR(36) NOT NULL PRIMARY KEY,
  ticket_id  VARCHAR(36) NOT NULL,
  author_id  VARCHAR(36) NOT NULL,
  body       VARCHAR(4000) NOT NULL,
  internal   BOOLEAN NOT NULL DEFAULT FALSE,             -- a note for HR only
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrtkm (ticket_id, created_at),
  CONSTRAINT fk_hrtkm_t FOREIGN KEY (ticket_id) REFERENCES hr_tickets(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 14. e-mail attachments (payslip PDF)
ALTER TABLE email_outbox ADD COLUMN attachments JSON NULL;     -- [{file_id, name}] files of the same organization
