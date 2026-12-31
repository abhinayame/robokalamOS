-- Phase 61: 18 HR features. New tables, and new nullable columns on existing ones. No existing rows are changed.

-- ---------------------------------------------------------------- 1. bank salary file layouts
ALTER TABLE hr_settings ADD COLUMN bank_layouts JSON NULL,                      -- [{id, name, bank, delimiter, header, columns:[{label, field}], codes:{same,neft,rtgs}, ifsc_prefix}]
  ADD COLUMN bank_debit_account VARCHAR(40) NULL;

-- ---------------------------------------------------------------- 2. ESI number, state-wise PT, LWF, challan rates
ALTER TABLE hr_employees ADD COLUMN work_state VARCHAR(40) NULL, ADD COLUMN esic_no VARCHAR(20) NULL;
ALTER TABLE hr_settings ADD COLUMN pt_state_slabs JSON NULL,                    -- {"Telangana": {"slabs":[{"upto":15000,"amount":0},...], "february_amount": null}}
  ADD COLUMN lwf_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN lwf_rules JSON NULL,                                               -- {"*": {"employee":2,"employer":5,"months":[6,12]}, "Karnataka": {...}}
  ADD COLUMN challan_rates JSON NULL,                                           -- {"pf_admin_percent":0.5,"edli_percent":0.5}
  ADD COLUMN tan VARCHAR(10) NULL;
ALTER TABLE hr_payroll ADD COLUMN lwf_paise BIGINT NOT NULL DEFAULT 0, ADD COLUMN lwf_employer_paise BIGINT NOT NULL DEFAULT 0, ADD COLUMN work_state VARCHAR(40) NULL;

-- ---------------------------------------------------------------- 3. TDS deposits (for the 24Q figures)
CREATE TABLE hr_tds_deposits (
  id              VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id          VARCHAR(36) NOT NULL,
  pay_month       CHAR(7) NOT NULL,
  amount_paise    BIGINT NOT NULL,
  bsr_code        VARCHAR(7) NOT NULL,
  challan_serial  VARCHAR(5) NOT NULL,
  deposited_on    DATE NOT NULL,
  note            VARCHAR(300) NULL,
  created_by      VARCHAR(36) NOT NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_hrtds (org_id, bsr_code, challan_serial, deposited_on),
  KEY idx_hrtds_month (org_id, pay_month),
  CONSTRAINT fk_hrtds_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_hrtds_amt CHECK (amount_paise > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 4. Form 12BB details (the items and proofs stay in hr_tax_declarations / hr_tax_items)
CREATE TABLE hr_form12bb (
  id                 VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id             VARCHAR(36) NOT NULL,
  user_id            VARCHAR(36) NOT NULL,
  fy                 VARCHAR(7) NOT NULL,
  rent_monthly_paise BIGINT NULL,
  rent_months        INT NULL,
  landlord_name      VARCHAR(120) NULL,
  landlord_pan       VARCHAR(10) NULL,
  landlord_address   VARCHAR(300) NULL,
  lta_paise          BIGINT NULL,
  lta_note           VARCHAR(300) NULL,
  lender_name        VARCHAR(120) NULL,
  lender_pan         VARCHAR(10) NULL,
  lender_address     VARCHAR(300) NULL,
  place              VARCHAR(80) NULL,
  signed_name        VARCHAR(120) NULL,
  signed_at          DATETIME(3) NULL,
  signed_ip          VARCHAR(45) NULL,
  updated_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_hr12bb (org_id, user_id, fy),
  CONSTRAINT fk_hr12bb_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hr12bb_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 5. exit letters issued in one step
ALTER TABLE hr_settlements ADD COLUMN statement_letter_id VARCHAR(36) NULL, ADD COLUMN experience_letter_id VARCHAR(36) NULL;

-- ---------------------------------------------------------------- 6. timesheets per project / school
CREATE TABLE hr_timesheets (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  user_id       VARCHAR(36) NOT NULL,
  work_date     DATE NOT NULL,
  project_kind  VARCHAR(10) NOT NULL,              -- workshop | school | batch | internal
  project_id    VARCHAR(36) NULL,
  label         VARCHAR(160) NOT NULL,
  minutes       INT NOT NULL,
  billable      BOOLEAN NOT NULL DEFAULT FALSE,
  note          VARCHAR(300) NULL,
  status        VARCHAR(10) NOT NULL DEFAULT 'submitted',
  decided_by    VARCHAR(36) NULL,
  decided_at    DATETIME(3) NULL,
  decision_note VARCHAR(300) NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrts_user (org_id, user_id, work_date),
  KEY idx_hrts_proj (org_id, project_kind, project_id),
  CONSTRAINT fk_hrts_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrts_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_hrts_kind CHECK (project_kind IN ('workshop','school','batch','internal')),
  CONSTRAINT chk_hrts_status CHECK (status IN ('submitted','approved','rejected')),
  CONSTRAINT chk_hrts_min CHECK (minutes > 0 AND minutes <= 1440)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE hr_bill_rates (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  project_kind  VARCHAR(10) NOT NULL,
  project_id    VARCHAR(36) NOT NULL,
  rate_paise    BIGINT NOT NULL,                   -- per hour
  updated_by    VARCHAR(36) NULL,
  updated_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_hrbr (org_id, project_kind, project_id),
  CONSTRAINT fk_hrbr_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_hrbr_rate CHECK (rate_paise >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 7. extra time: minimum minutes beyond the shift before it is listed
ALTER TABLE hr_settings ADD COLUMN ot_min_minutes INT NOT NULL DEFAULT 30;

-- ---------------------------------------------------------------- 8. multi-step approvals
CREATE TABLE hr_approval_rules (
  id             VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id         VARCHAR(36) NOT NULL,
  kind           VARCHAR(10) NOT NULL,             -- leave | claim | travel | request
  min_amount_paise BIGINT NULL,                    -- claims and travel: applies at or above this amount
  min_days       DECIMAL(5,1) NULL,                -- leave: applies at or above this many days
  steps          JSON NOT NULL,                    -- ["manager","hr","owner"]
  active         BOOLEAN NOT NULL DEFAULT TRUE,
  created_by     VARCHAR(36) NOT NULL,
  created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrapr (org_id, kind, active),
  CONSTRAINT fk_hrapr_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_hrapr_kind CHECK (kind IN ('leave','claim','travel','request'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE hr_approval_steps (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  kind        VARCHAR(10) NOT NULL,
  ref_id      VARCHAR(36) NOT NULL,
  rule_id     VARCHAR(36) NULL,
  step_no     INT NOT NULL,
  approver    VARCHAR(8) NOT NULL,                 -- manager | hr | owner
  status      VARCHAR(10) NOT NULL DEFAULT 'pending',
  decided_by  VARCHAR(36) NULL,
  decided_at  DATETIME(3) NULL,
  note        VARCHAR(300) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_hraps (kind, ref_id, step_no),
  KEY idx_hraps_org (org_id, status),
  CONSTRAINT fk_hraps_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_hraps_approver CHECK (approver IN ('manager','hr','owner')),
  CONSTRAINT chk_hraps_status CHECK (status IN ('pending','approved','rejected','skipped'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 9. OKRs
CREATE TABLE hr_okrs (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  level         VARCHAR(10) NOT NULL,              -- company | team | personal
  parent_id     VARCHAR(36) NULL,
  department    VARCHAR(80) NULL,
  owner_user_id VARCHAR(36) NULL,
  title         VARCHAR(200) NOT NULL,
  description   VARCHAR(1000) NULL,
  period_label  VARCHAR(30) NOT NULL,
  period_from   DATE NOT NULL,
  period_to     DATE NOT NULL,
  status        VARCHAR(8) NOT NULL DEFAULT 'active',
  created_by    VARCHAR(36) NOT NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_hrokr (org_id, period_from, period_to),
  KEY idx_hrokr_owner (org_id, owner_user_id),
  CONSTRAINT fk_hrokr_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_hrokr_level CHECK (level IN ('company','team','personal')),
  CONSTRAINT chk_hrokr_status CHECK (status IN ('active','done','dropped')),
  CONSTRAINT chk_hrokr_dates CHECK (period_to >= period_from)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE hr_key_results (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  okr_id        VARCHAR(36) NOT NULL,
  title         VARCHAR(200) NOT NULL,
  start_value   DECIMAL(14,2) NOT NULL DEFAULT 0,
  target_value  DECIMAL(14,2) NOT NULL,
  current_value DECIMAL(14,2) NOT NULL DEFAULT 0,
  unit          VARCHAR(20) NULL,
  weight        INT NOT NULL DEFAULT 1,
  updated_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_hrkr (okr_id),
  CONSTRAINT fk_hrkr_okr FOREIGN KEY (okr_id) REFERENCES hr_okrs(id) ON DELETE CASCADE,
  CONSTRAINT chk_hrkr_weight CHECK (weight BETWEEN 1 AND 10),
  CONSTRAINT chk_hrkr_target CHECK (target_value <> start_value)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE hr_kr_checkins (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  kr_id       VARCHAR(36) NOT NULL,
  value       DECIMAL(14,2) NOT NULL,
  note        VARCHAR(300) NULL,
  by_user_id  VARCHAR(36) NOT NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrkrc (kr_id, created_at),
  CONSTRAINT fk_hrkrc_kr FOREIGN KEY (kr_id) REFERENCES hr_key_results(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 10. 9-box ratings and succession
CREATE TABLE hr_talent_ratings (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  user_id      VARCHAR(36) NOT NULL,
  period       VARCHAR(20) NOT NULL,
  performance  TINYINT NOT NULL,
  potential    TINYINT NOT NULL,
  note         VARCHAR(500) NULL,
  rated_by     VARCHAR(36) NOT NULL,
  updated_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_hrtal (org_id, user_id, period),
  CONSTRAINT fk_hrtal_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrtal_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_hrtal_vals CHECK (performance BETWEEN 1 AND 3 AND potential BETWEEN 1 AND 3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE hr_key_roles (
  id              VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id          VARCHAR(36) NOT NULL,
  title           VARCHAR(120) NOT NULL,
  department      VARCHAR(80) NULL,
  holder_user_id  VARCHAR(36) NULL,
  risk            VARCHAR(6) NOT NULL DEFAULT 'medium',   -- how hard it would be to lose the holder
  note            VARCHAR(500) NULL,
  created_by      VARCHAR(36) NOT NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrkrole (org_id),
  CONSTRAINT fk_hrkrole_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_hrkrole_risk CHECK (risk IN ('low','medium','high'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE hr_successors (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  role_id     VARCHAR(36) NOT NULL,
  user_id     VARCHAR(36) NOT NULL,
  readiness   VARCHAR(10) NOT NULL,                -- now | 1_2_years | later
  note        VARCHAR(300) NULL,
  created_by  VARCHAR(36) NOT NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_hrsucc (role_id, user_id),
  CONSTRAINT fk_hrsucc_role FOREIGN KEY (role_id) REFERENCES hr_key_roles(id) ON DELETE CASCADE,
  CONSTRAINT fk_hrsucc_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_hrsucc_ready CHECK (readiness IN ('now','1_2_years','later'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 11. headcount plan
CREATE TABLE hr_headcount_plans (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  fy            VARCHAR(7) NOT NULL,
  department    VARCHAR(80) NOT NULL,
  positions     INT NOT NULL,
  budget_paise  BIGINT NULL,                       -- yearly pay budget for the department
  note          VARCHAR(300) NULL,
  status        VARCHAR(8) NOT NULL DEFAULT 'proposed',
  approved_by   VARCHAR(36) NULL,
  approved_at   DATETIME(3) NULL,
  created_by    VARCHAR(36) NOT NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_hrhc (org_id, fy, department),
  CONSTRAINT fk_hrhc_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_hrhc_status CHECK (status IN ('proposed','approved')),
  CONSTRAINT chk_hrhc_pos CHECK (positions >= 0 AND positions <= 100000)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE hr_settings ADD COLUMN headcount_enforce BOOLEAN NOT NULL DEFAULT FALSE;

-- ---------------------------------------------------------------- 12. skills and certificates
CREATE TABLE hr_skills (
  id         VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id     VARCHAR(36) NOT NULL,
  name       VARCHAR(80) NOT NULL,
  category   VARCHAR(40) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_hrskill (org_id, name),
  CONSTRAINT fk_hrskill_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE hr_person_skills (
  id             VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id         VARCHAR(36) NOT NULL,
  user_id        VARCHAR(36) NOT NULL,
  skill_id       VARCHAR(36) NOT NULL,
  level          TINYINT NOT NULL,
  cert_name      VARCHAR(160) NULL,
  cert_file_id   VARCHAR(36) NULL,
  issued_on      DATE NULL,
  expires_on     DATE NULL,
  verified_by    VARCHAR(36) NULL,
  verified_at    DATETIME(3) NULL,
  expiry_alerted DATE NULL,
  updated_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_hrpsk (org_id, user_id, skill_id),
  KEY idx_hrpsk_exp (org_id, expires_on),
  CONSTRAINT fk_hrpsk_skill FOREIGN KEY (skill_id) REFERENCES hr_skills(id) ON DELETE CASCADE,
  CONSTRAINT fk_hrpsk_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_hrpsk_level CHECK (level BETWEEN 1 AND 5)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE hr_course_skills (
  id         VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id     VARCHAR(36) NOT NULL,
  course_id  VARCHAR(36) NOT NULL,
  skill_id   VARCHAR(36) NOT NULL,
  min_level  TINYINT NOT NULL DEFAULT 1,
  UNIQUE KEY uq_hrcsk (course_id, skill_id),
  CONSTRAINT fk_hrcsk_skill FOREIGN KEY (skill_id) REFERENCES hr_skills(id) ON DELETE CASCADE,
  CONSTRAINT fk_hrcsk_course FOREIGN KEY (course_id) REFERENCES courses(id),
  CONSTRAINT chk_hrcsk_level CHECK (min_level BETWEEN 1 AND 5)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 13. travel requests and advances; 14. bills read from photos
CREATE TABLE hr_travel (
  id              VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id          VARCHAR(36) NOT NULL,
  user_id         VARCHAR(36) NOT NULL,
  purpose         VARCHAR(300) NOT NULL,
  from_place      VARCHAR(120) NOT NULL,
  to_place        VARCHAR(120) NOT NULL,
  depart_on       DATE NOT NULL,
  return_on       DATE NOT NULL,
  mode            VARCHAR(10) NOT NULL,
  estimate_paise  BIGINT NOT NULL DEFAULT 0,
  advance_paise   BIGINT NOT NULL DEFAULT 0,       -- asked for
  status          VARCHAR(10) NOT NULL DEFAULT 'pending',
  decided_by      VARCHAR(36) NULL,
  decided_at      DATETIME(3) NULL,
  decision_note   VARCHAR(300) NULL,
  advance_paid_paise BIGINT NULL,
  advance_paid_on DATE NULL,
  advance_ref     VARCHAR(80) NULL,
  settled_at      DATETIME(3) NULL,
  settled_by      VARCHAR(36) NULL,
  settle_advance_id VARCHAR(36) NULL,              -- the hr_advances row that recovers the advance with salary
  settle_note     VARCHAR(300) NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrtrv (org_id, status),
  KEY idx_hrtrv_user (org_id, user_id, depart_on),
  CONSTRAINT fk_hrtrv_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrtrv_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_hrtrv_status CHECK (status IN ('pending','approved','rejected','cancelled','settled')),
  CONSTRAINT chk_hrtrv_mode CHECK (mode IN ('bus','train','flight','car','bike','other')),
  CONSTRAINT chk_hrtrv_dates CHECK (return_on >= depart_on),
  CONSTRAINT chk_hrtrv_amt CHECK (estimate_paise >= 0 AND advance_paise >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE hr_bill_reads (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  user_id     VARCHAR(36) NOT NULL,
  file_id     VARCHAR(36) NOT NULL,
  result      JSON NULL,                           -- what the AI read; NULL when it could not read the bill
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrbill (org_id, user_id, created_at),
  CONSTRAINT fk_hrbill_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE hr_claims ADD COLUMN travel_id VARCHAR(36) NULL, ADD COLUMN gstin VARCHAR(15) NULL, ADD COLUMN vendor VARCHAR(120) NULL, ADD COLUMN bill_read_id VARCHAR(36) NULL,
  ADD KEY idx_hrclaim_travel (travel_id);

-- ---------------------------------------------------------------- 15. milestones posted to Recognition
ALTER TABLE hr_recognitions ADD COLUMN auto_kind VARCHAR(20) NULL;
ALTER TABLE hr_settings ADD COLUMN milestones_on BOOLEAN NOT NULL DEFAULT FALSE, ADD COLUMN milestone_rewards JSON NULL;   -- {"1":500,"5":5000,"days_100":0,"confirmed":0} in rupees
CREATE TABLE hr_milestones (
  id             VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id         VARCHAR(36) NOT NULL,
  user_id        VARCHAR(36) NOT NULL,
  kind           VARCHAR(12) NOT NULL,             -- anniversary | days_100 | confirmed
  mkey           VARCHAR(20) NOT NULL,
  on_date        DATE NOT NULL,
  recognition_id VARCHAR(36) NULL,
  bonus_id       VARCHAR(36) NULL,
  created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_hrmile (org_id, user_id, kind, mkey),
  CONSTRAINT fk_hrmile_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_hrmile_kind CHECK (kind IN ('anniversary','days_100','confirmed'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 16. exit interviews
CREATE TABLE hr_exit_interviews (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  user_id       VARCHAR(36) NOT NULL,
  reason        VARCHAR(16) NOT NULL,
  voluntary     BOOLEAN NOT NULL DEFAULT TRUE,
  would_rejoin  VARCHAR(5) NULL,
  ratings       JSON NULL,                         -- {"manager":4,"growth":2,"pay":3,"culture":4,"workload":3}
  liked         VARCHAR(1000) NULL,
  improve       VARCHAR(1000) NULL,
  comments      VARCHAR(2000) NULL,
  source        VARCHAR(4) NOT NULL,               -- self | hr
  filled_by     VARCHAR(36) NOT NULL,
  department    VARCHAR(80) NULL,                  -- as it was when they left
  manager_id    VARCHAR(36) NULL,
  submitted_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_hrexit (org_id, user_id),
  CONSTRAINT fk_hrexit_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrexit_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_hrexit_reason CHECK (reason IN ('better_pay','growth','manager','relocation','studies','health','family','workload','culture','contract_end','performance','other')),
  CONSTRAINT chk_hrexit_rejoin CHECK (would_rejoin IS NULL OR would_rejoin IN ('yes','no','maybe')),
  CONSTRAINT chk_hrexit_source CHECK (source IN ('self','hr'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 18. substitutes for classes and workshops
CREATE TABLE hr_sub_needs (
  id              VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id          VARCHAR(36) NOT NULL,
  leave_id        VARCHAR(36) NULL,
  absent_user_id  VARCHAR(36) NOT NULL,
  kind            VARCHAR(8) NOT NULL,             -- class | workshop
  session_id      VARCHAR(36) NULL,
  workshop_id     VARCHAR(36) NULL,
  work_date       DATE NOT NULL,
  title           VARCHAR(200) NOT NULL,
  status          VARCHAR(10) NOT NULL DEFAULT 'open',
  filled_by       VARCHAR(36) NULL,
  filled_at       DATETIME(3) NULL,
  access_mode     VARCHAR(12) NULL,                -- how the substitute got the batch: added | reactivated | existing
  access_removed_at DATETIME(3) NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_hrsubn_session (session_id, absent_user_id),
  UNIQUE KEY uq_hrsubn_workshop (workshop_id, absent_user_id),
  KEY idx_hrsubn (org_id, status, work_date),
  CONSTRAINT fk_hrsubn_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_hrsubn_kind CHECK (kind IN ('class','workshop')),
  CONSTRAINT chk_hrsubn_status CHECK (status IN ('open','filled','none_found','cancelled'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE hr_sub_offers (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  need_id      VARCHAR(36) NOT NULL,
  user_id      VARCHAR(36) NOT NULL,
  score        INT NOT NULL DEFAULT 0,
  reasons      VARCHAR(300) NULL,
  status       VARCHAR(10) NOT NULL DEFAULT 'offered',
  answered_at  DATETIME(3) NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_hrsubo (need_id, user_id),
  KEY idx_hrsubo_user (org_id, user_id, status),
  CONSTRAINT fk_hrsubo_need FOREIGN KEY (need_id) REFERENCES hr_sub_needs(id) ON DELETE CASCADE,
  CONSTRAINT chk_hrsubo_status CHECK (status IN ('offered','accepted','declined','closed'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE class_sessions ADD COLUMN substitute_user_id VARCHAR(36) NULL;
