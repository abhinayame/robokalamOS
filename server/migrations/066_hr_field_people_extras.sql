-- Phase 59: field staff, people operations and owner tools on top of HRMS SJ (phases 56-58).
-- Adds tables and nullable / defaulted columns only. No existing row is changed except where a default fills a new column.

-- ---------------------------------------------------------------- 1. beat plans: who visits which schools / families / places on a day
CREATE TABLE hr_beats (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  user_id     VARCHAR(36) NOT NULL,
  beat_date   DATE NOT NULL,
  note        VARCHAR(500) NULL,
  created_by  VARCHAR(36) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_hrbeat (org_id, user_id, beat_date),
  KEY idx_hrbeat_day (org_id, beat_date),
  CONSTRAINT fk_hrbeat_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrbeat_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE hr_beat_stops (
  id             VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id         VARCHAR(36) NOT NULL,
  beat_id        VARCHAR(36) NOT NULL,
  seq            INT NOT NULL,
  partner_id     VARCHAR(36) NULL,                      -- a school (demo_partners)
  learner_id     VARCHAR(36) NULL,                      -- a family / lead (learners)
  location_id    VARCHAR(36) NULL,                      -- a saved work location
  title          VARCHAR(160) NOT NULL,
  lat            DECIMAL(9,6) NULL,
  lng            DECIMAL(9,6) NULL,
  purpose        VARCHAR(40) NOT NULL DEFAULT 'meeting',
  visit_id       VARCHAR(36) NULL,                      -- the visit that covered it
  done_at        DATETIME(3) NULL,
  skipped_reason VARCHAR(300) NULL,
  KEY idx_hrbstop (beat_id, seq),
  CONSTRAINT fk_hrbstop_beat FOREIGN KEY (beat_id) REFERENCES hr_beats(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 3 + 4. visits linked to the CRM, with a short form
ALTER TABLE hr_visits
  ADD COLUMN partner_id   VARCHAR(36) NULL,
  ADD COLUMN learner_id   VARCHAR(36) NULL,
  ADD COLUMN beat_stop_id VARCHAR(36) NULL,
  ADD COLUMN form_answers JSON NULL,
  ADD COLUMN followup_on  DATE NULL,
  ADD KEY idx_hrvisit_partner (partner_id),
  ADD KEY idx_hrvisit_learner (learner_id);
CREATE TABLE hr_visit_forms (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  purpose     VARCHAR(40) NOT NULL,
  fields      JSON NOT NULL,                            -- [{key, label, type: text|number|yesno|choice, options?, required}]
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by  VARCHAR(36) NULL,
  updated_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_hrvform (org_id, purpose),
  CONSTRAINT fk_hrvform_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 5. kits handed over / collected on a visit (existing stock moves)
ALTER TABLE inventory_moves ADD COLUMN visit_id VARCHAR(36) NULL, ADD KEY idx_moves_visit (visit_id);

-- ---------------------------------------------------------------- 6. travel rate by vehicle; fuel and toll bills
ALTER TABLE hr_employees
  ADD COLUMN vehicle_type   VARCHAR(16) NULL,           -- two_wheeler | car | public | none
  ADD COLUMN territory_id   VARCHAR(36) NULL,
  ADD COLUMN branch_id      VARCHAR(36) NULL,           -- for branch reports (staff cost)
  ADD COLUMN uan            VARCHAR(12) NULL,           -- EPFO universal account number (PF ECR file)
  ADD COLUMN pan            VARCHAR(10) NULL,
  ADD COLUMN contract_end   DATE NULL,
  ADD COLUMN contract_reminded_stage INT NULL,
  ADD CONSTRAINT chk_hremp_vehicle CHECK (vehicle_type IS NULL OR vehicle_type IN ('two_wheeler','car','public','none'));
ALTER TABLE hr_claims DROP CONSTRAINT chk_hrclaim_cat,
  ADD CONSTRAINT chk_hrclaim_cat CHECK (category IN ('travel','kits','food','phone','stationery','fuel','toll','other'));

-- ---------------------------------------------------------------- settings for everything below
ALTER TABLE hr_settings
  ADD COLUMN track_rates_paise          JSON NULL,      -- {"two_wheeler": paise per km, "car": ..., "public": ...}; empty: the single rate
  ADD COLUMN daily_summary_manager      BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN leave_away_warn_pct        INT NOT NULL DEFAULT 30,
  ADD COLUMN regularization_limit       INT NULL,       -- corrections a person may ask for per month; NULL = no limit
  ADD COLUMN manager_approvals          BOOLEAN NOT NULL DEFAULT FALSE,  -- reporting managers decide their team's leave and requests
  ADD COLUMN tds_old_slabs              JSON NULL,
  ADD COLUMN tds_old_rebate_upto_paise  BIGINT NOT NULL DEFAULT 50000000,
  ADD COLUMN tds_old_standard_deduction_paise BIGINT NOT NULL DEFAULT 5000000,
  ADD COLUMN wa_self_service            BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN doc_remind_days            VARCHAR(40) NOT NULL DEFAULT '30,7,0';

-- ---------------------------------------------------------------- 8. areas (territories)
CREATE TABLE hr_territories (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  name        VARCHAR(80) NOT NULL,
  polygon     JSON NOT NULL,                            -- [[lat, lng], ...] at least 3 corners
  color       VARCHAR(9) NOT NULL DEFAULT '#2563eb',
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_hrterr (org_id, name),
  CONSTRAINT fk_hrterr_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE hr_track_events DROP CONSTRAINT chk_hrte_kind,
  ADD CONSTRAINT chk_hrte_kind CHECK (kind IN ('gps_off','gps_on','permission_off','permission_on','mock','no_signal','signal_back','battery_low','tracking_start','tracking_stop','app_stopped','consent_on','consent_off','jump','outside_area'));

-- ---------------------------------------------------------------- 11. shift rosters and swaps
CREATE TABLE hr_shifts (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  name          VARCHAR(40) NOT NULL,
  start_time    TIME NOT NULL,
  end_time      TIME NOT NULL,
  grace_minutes INT NOT NULL DEFAULT 10,
  color         VARCHAR(9) NOT NULL DEFAULT '#e8352a',
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE KEY uq_hrshift (org_id, name),
  CONSTRAINT fk_hrshift_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE hr_roster (
  org_id     VARCHAR(36) NOT NULL,
  user_id    VARCHAR(36) NOT NULL,
  work_date  DATE NOT NULL,
  shift_id   VARCHAR(36) NULL,                          -- NULL = day off on the roster
  updated_by VARCHAR(36) NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (user_id, work_date),
  KEY idx_hrroster (org_id, work_date),
  CONSTRAINT fk_hrroster_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE hr_shift_swaps (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  from_user_id VARCHAR(36) NOT NULL,
  to_user_id   VARCHAR(36) NOT NULL,
  work_date    DATE NOT NULL,
  reason       VARCHAR(300) NULL,
  status       VARCHAR(12) NOT NULL DEFAULT 'asked',     -- asked (waiting for colleague) | agreed (waiting for HR) | approved | declined | rejected | cancelled
  peer_at      DATETIME(3) NULL,
  decided_by   VARCHAR(36) NULL,
  decided_at   DATETIME(3) NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrswap (org_id, status, work_date),
  CONSTRAINT fk_hrswap_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_hrswap_status CHECK (status IN ('asked','agreed','approved','declined','rejected','cancelled'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 14. tax regime + investment proofs, bonuses, PF ECR
CREATE TABLE hr_tax_declarations (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  user_id      VARCHAR(36) NOT NULL,
  fy           VARCHAR(7) NOT NULL,                     -- '2026-27'
  regime       VARCHAR(3) NOT NULL DEFAULT 'new',
  status       VARCHAR(10) NOT NULL DEFAULT 'draft',     -- draft | submitted | verified
  verified_by  VARCHAR(36) NULL,
  verified_at  DATETIME(3) NULL,
  updated_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_hrtax (org_id, user_id, fy),
  CONSTRAINT fk_hrtax_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_hrtax_regime CHECK (regime IN ('new','old')),
  CONSTRAINT chk_hrtax_status CHECK (status IN ('draft','submitted','verified'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE hr_tax_items (
  id              VARCHAR(36) NOT NULL PRIMARY KEY,
  declaration_id  VARCHAR(36) NOT NULL,
  section         VARCHAR(12) NOT NULL,                 -- 80C | 80D | 80CCD1B | 24B | HRA | 80E | 80G | OTHER
  label           VARCHAR(160) NOT NULL,
  declared_paise  BIGINT NOT NULL,
  allowed_paise   BIGINT NULL,                          -- set by HR after checking the proof
  proof_file_id   VARCHAR(36) NULL,
  KEY idx_hrtaxitem (declaration_id),
  CONSTRAINT fk_hrtaxitem_decl FOREIGN KEY (declaration_id) REFERENCES hr_tax_declarations(id) ON DELETE CASCADE,
  CONSTRAINT chk_hrtaxitem_amt CHECK (declared_paise >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE hr_bonuses (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  user_id      VARCHAR(36) NOT NULL,
  pay_month    VARCHAR(7) NOT NULL,
  kind         VARCHAR(10) NOT NULL DEFAULT 'bonus',     -- bonus | incentive
  amount_paise BIGINT NOT NULL,
  note         VARCHAR(300) NULL,
  target_id    VARCHAR(36) NULL,
  payroll_id   VARCHAR(36) NULL,
  created_by   VARCHAR(36) NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrbonus (org_id, user_id, pay_month),
  UNIQUE KEY uq_hrbonus_target (target_id),
  CONSTRAINT fk_hrbonus_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_hrbonus_kind CHECK (kind IN ('bonus','incentive')),
  CONSTRAINT chk_hrbonus_amt CHECK (amount_paise > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE hr_payroll ADD COLUMN bonus_paise BIGINT NOT NULL DEFAULT 0, ADD COLUMN tax_regime VARCHAR(3) NULL;

-- ---------------------------------------------------------------- 16. targets and incentives
CREATE TABLE hr_targets (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  user_id       VARCHAR(36) NOT NULL,
  month         VARCHAR(7) NOT NULL,
  metric        VARCHAR(20) NOT NULL,                   -- visits | demos_attended | enrolments | leads_converted | school_contracts
  target        INT NOT NULL,
  incentive     VARCHAR(10) NOT NULL DEFAULT 'none',     -- none | flat | per_unit
  amount_paise  BIGINT NOT NULL DEFAULT 0,
  created_by    VARCHAR(36) NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_hrtarget (org_id, user_id, month, metric),
  CONSTRAINT fk_hrtarget_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_hrtarget_metric CHECK (metric IN ('visits','demos_attended','enrolments','leads_converted','school_contracts')),
  CONSTRAINT chk_hrtarget_inc CHECK (incentive IN ('none','flat','per_unit')),
  CONSTRAINT chk_hrtarget_num CHECK (target > 0 AND amount_paise >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 17. staff surveys (anonymous answers keep no user)
CREATE TABLE hr_surveys (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  title       VARCHAR(160) NOT NULL,
  questions   JSON NOT NULL,                            -- [{key, text, type: enps|scale|choice|text, options?}]
  anonymous   BOOLEAN NOT NULL DEFAULT TRUE,
  status      VARCHAR(8) NOT NULL DEFAULT 'draft',       -- draft | open | closed
  closes_on   DATE NULL,
  created_by  VARCHAR(36) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrsurvey (org_id, status),
  CONSTRAINT fk_hrsurvey_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_hrsurvey_status CHECK (status IN ('draft','open','closed'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE hr_survey_done (
  survey_id VARCHAR(36) NOT NULL,
  user_id   VARCHAR(36) NOT NULL,
  done_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (survey_id, user_id),
  CONSTRAINT fk_hrsdone_survey FOREIGN KEY (survey_id) REFERENCES hr_surveys(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE hr_survey_answers (
  id         VARCHAR(36) NOT NULL PRIMARY KEY,
  survey_id  VARCHAR(36) NOT NULL,
  user_id    VARCHAR(36) NULL,                          -- NULL for anonymous surveys
  answers    JSON NOT NULL,
  created_on DATE NOT NULL,                             -- the day only, so anonymous answers cannot be matched to the done list by time
  KEY idx_hrsans (survey_id),
  CONSTRAINT fk_hrsans_survey FOREIGN KEY (survey_id) REFERENCES hr_surveys(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------- 18. document expiry reminders
ALTER TABLE hr_documents ADD COLUMN reminded_stage INT NULL;
