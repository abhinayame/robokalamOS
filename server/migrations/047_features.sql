-- Phase 45: fee autopay, unpaid-booking nudge, payment screenshots, WhatsApp sign-in codes, competitions and events,
-- holiday calendar, bot option results and GST invoices. Additive only: no existing column or row changes meaning.

-- ------------------------------------------------------------------ permissions (admins get them all; accountants get money ones)
INSERT INTO permissions (id, code, description) VALUES
  (UUID(), 'events:manage', 'Create competitions and events, manage teams and issue certificates'),
  (UUID(), 'calendar:manage', 'Close a branch for holidays and move or cancel the classes');
INSERT INTO role_permissions (role_id, permission_id)
  SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN ('events:manage','calendar:manage') WHERE r.code IN ('owner','super_admin','org_admin','branch_admin')
  ON DUPLICATE KEY UPDATE role_id = role_id;

-- ------------------------------------------------------------------ F1 fee autopay (Razorpay Subscriptions: UPI AutoPay / e-mandate)
CREATE TABLE fee_autopay (
  id                        VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id                    VARCHAR(36) NOT NULL,
  learner_id                VARCHAR(36) NOT NULL,
  provider_plan_id          VARCHAR(80) NULL,
  provider_subscription_id  VARCHAR(80) NULL,
  amount_paise              INT NOT NULL,
  period                    VARCHAR(10) NOT NULL DEFAULT 'monthly',   -- monthly | weekly | yearly
  total_count               SMALLINT NOT NULL DEFAULT 12,
  charged_count             SMALLINT NOT NULL DEFAULT 0,
  status                    VARCHAR(14) NOT NULL DEFAULT 'created',   -- created | authenticated | active | paused | halted | cancelled | completed | failed
  short_url                 VARCHAR(300) NULL,                        -- where the parent approves the mandate
  last_charged_at           DATETIME(3) NULL,
  last_error                VARCHAR(300) NULL,
  cancelled_at              DATETIME(3) NULL,
  created_by                VARCHAR(36) NULL,
  created_at                DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at                DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  live_key                  VARCHAR(36) GENERATED ALWAYS AS (IF(status IN ('created','authenticated','active','paused','halted'), learner_id, NULL)) STORED,
  UNIQUE KEY uq_autopay_sub (provider_subscription_id),
  UNIQUE KEY uq_autopay_live (org_id, live_key),                          -- one live mandate per learner
  KEY idx_autopay_org (org_id, status),
  CONSTRAINT fk_autopay_learner FOREIGN KEY (learner_id, org_id) REFERENCES learners (id, org_id),
  CONSTRAINT chk_autopay_status CHECK (status IN ('created','authenticated','active','paused','halted','cancelled','completed','failed')),
  CONSTRAINT chk_autopay_period CHECK (period IN ('weekly','monthly','yearly')),
  CONSTRAINT chk_autopay_amount CHECK (amount_paise > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------ F2 unpaid booking: one WhatsApp nudge while the seat is still held
ALTER TABLE demo_bookings ADD COLUMN nudged_at DATETIME(3) NULL;
ALTER TABLE organizations ADD COLUMN demo_nudge_minutes SMALLINT NOT NULL DEFAULT 10;   -- 0 = off

-- ------------------------------------------------------------------ F3 payment screenshots sent on WhatsApp
CREATE TABLE payment_proofs (
  id              VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id          VARCHAR(36) NOT NULL,
  phone           VARCHAR(40) NOT NULL,
  media_id        VARCHAR(36) NULL,                      -- wa_media row holding the image
  learner_id      VARCHAR(36) NULL,                      -- the family the number belongs to, when known
  read_status     VARCHAR(10) NOT NULL DEFAULT 'none',   -- none | read | unclear | off  (the AI reading, never a confirmation)
  read_amount     DECIMAL(12,2) NULL,
  read_reference  VARCHAR(60) NULL,                      -- UTR / UPI reference as read from the picture
  read_paid_at    VARCHAR(40) NULL,
  read_payee      VARCHAR(120) NULL,
  status          VARCHAR(10) NOT NULL DEFAULT 'new',    -- new | recorded | matched | rejected
  payment_id      VARCHAR(36) NULL,                      -- the payment it was recorded as, or matched to
  decided_by      VARCHAR(36) NULL,
  decided_at      DATETIME(3) NULL,
  note            VARCHAR(300) NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_proofs_org (org_id, status, created_at),
  KEY idx_proofs_ref (org_id, read_reference),
  CONSTRAINT chk_proofs_status CHECK (status IN ('new','recorded','matched','rejected')),
  CONSTRAINT chk_proofs_read CHECK (read_status IN ('none','read','unclear','off'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------ F4 sign in with a WhatsApp code (same users, same sessions)
CREATE TABLE login_codes (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  user_id     VARCHAR(36) NOT NULL,
  phone       VARCHAR(20) NOT NULL,
  code_hash   CHAR(64) NOT NULL,
  attempts    TINYINT NOT NULL DEFAULT 0,
  expires_at  DATETIME(3) NOT NULL,
  used_at     DATETIME(3) NULL,
  ip          VARCHAR(64) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_codes_phone (phone, created_at),
  KEY idx_codes_user (user_id, created_at),
  CONSTRAINT fk_codes_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE organizations
  ADD COLUMN wa_login_enabled  BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN wa_otp_template   VARCHAR(120) NULL,          -- the AUTHENTICATION template's name in WhatsApp Manager
  ADD COLUMN wa_otp_language   VARCHAR(12) NOT NULL DEFAULT 'en';

-- ------------------------------------------------------------------ F6 competitions and events
CREATE TABLE comp_events (
  id                     VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id                 VARCHAR(36) NOT NULL,
  branch_id              VARCHAR(36) NULL,
  slug                   VARCHAR(80) NOT NULL,
  title                  VARCHAR(160) NOT NULL,
  kind                   VARCHAR(12) NOT NULL DEFAULT 'competition',   -- competition | event | workshop | exhibition
  description            TEXT NULL,
  venue                  VARCHAR(255) NULL,
  starts_at              DATETIME(3) NOT NULL,
  ends_at                DATETIME(3) NULL,
  register_by            DATETIME(3) NULL,
  fee_paise              INT NOT NULL DEFAULT 0,                       -- per team; 0 = free
  team_min               TINYINT NOT NULL DEFAULT 1,
  team_max               TINYINT NOT NULL DEFAULT 1,
  capacity               INT NULL,                                     -- teams; NULL = no limit
  grade_min              TINYINT NULL,
  grade_max              TINYINT NULL,
  open_to_public         BOOLEAN NOT NULL DEFAULT TRUE,                -- families who are not learners yet may register
  certificate_design_id  VARCHAR(36) NULL,
  status                 VARCHAR(10) NOT NULL DEFAULT 'draft',         -- draft | open | closed | done | cancelled
  reminded_at            DATETIME(3) NULL,
  created_by             VARCHAR(36) NULL,
  created_at             DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at             DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_events_slug (org_id, slug),
  KEY idx_events_org (org_id, status, starts_at),
  CONSTRAINT fk_events_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_events_status CHECK (status IN ('draft','open','closed','done','cancelled')),
  CONSTRAINT chk_events_kind CHECK (kind IN ('competition','event','workshop','exhibition')),
  CONSTRAINT chk_events_team CHECK (team_min >= 1 AND team_max >= team_min AND team_max <= 10),
  CONSTRAINT chk_events_fee CHECK (fee_paise >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE comp_teams (
  id                VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id            VARCHAR(36) NOT NULL,
  event_id          VARCHAR(36) NOT NULL,
  name              VARCHAR(120) NOT NULL,
  contact_name      VARCHAR(160) NULL,
  contact_phone     VARCHAR(20) NULL,
  contact_email     VARCHAR(190) NULL,
  status            VARCHAR(16) NOT NULL DEFAULT 'registered',   -- pending_payment | registered | cancelled
  amount_paise      INT NOT NULL DEFAULT 0,
  payment_status    VARCHAR(10) NOT NULL DEFAULT 'none',         -- none | pending | paid
  provider_link_id  VARCHAR(80) NULL,
  pay_url           VARCHAR(300) NULL,
  payment_id        VARCHAR(36) NULL,
  paid_at           DATETIME(3) NULL,
  result            VARCHAR(60) NULL,                            -- Winner, Runner-up, Special mention … (staff enter it)
  created_via       VARCHAR(10) NOT NULL DEFAULT 'staff',        -- staff | public
  created_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_teams_name (event_id, name),
  UNIQUE KEY uq_teams_link (provider_link_id),
  KEY idx_teams_event (event_id, status),
  CONSTRAINT fk_teams_event FOREIGN KEY (event_id) REFERENCES comp_events(id),
  CONSTRAINT chk_teams_status CHECK (status IN ('pending_payment','registered','cancelled')),
  CONSTRAINT chk_teams_pay CHECK (payment_status IN ('none','pending','paid'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE comp_members (
  id               VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id           VARCHAR(36) NOT NULL,
  event_id         VARCHAR(36) NOT NULL,
  team_id          VARCHAR(36) NOT NULL,
  learner_id       VARCHAR(36) NOT NULL,
  certificate_id   VARCHAR(36) NULL,
  live_key         VARCHAR(36) NULL,                              -- = learner_id while the team is live: one team per child per event
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_members_live (event_id, live_key),
  KEY idx_members_team (team_id),
  KEY idx_members_learner (learner_id),
  CONSTRAINT fk_members_team FOREIGN KEY (team_id) REFERENCES comp_teams(id),
  CONSTRAINT fk_members_learner FOREIGN KEY (learner_id, org_id) REFERENCES learners (id, org_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------ F7 holiday calendar
CREATE TABLE closures (
  id               VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id           VARCHAR(36) NOT NULL,
  branch_id        VARCHAR(36) NULL,                   -- NULL = every branch
  title            VARCHAR(160) NOT NULL,
  from_date        DATE NOT NULL,
  to_date          DATE NOT NULL,
  class_action     VARCHAR(8) NOT NULL DEFAULT 'cancel',   -- cancel | shift (to the same weekday and time after the closure) | none
  sessions_cancelled INT NOT NULL DEFAULT 0,
  sessions_moved   INT NOT NULL DEFAULT 0,
  notice_text      VARCHAR(1000) NULL,
  notice_sent_at   DATETIME(3) NULL,
  notice_count     INT NOT NULL DEFAULT 0,
  status           VARCHAR(10) NOT NULL DEFAULT 'active',  -- active | removed
  created_by       VARCHAR(36) NULL,
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_closures_org (org_id, status, from_date),
  CONSTRAINT fk_closures_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_closures_dates CHECK (to_date >= from_date),
  CONSTRAINT chk_closures_action CHECK (class_action IN ('cancel','shift','none')),
  CONSTRAINT chk_closures_status CHECK (status IN ('active','removed'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE class_sessions ADD COLUMN closure_id VARCHAR(36) NULL, ADD COLUMN moved_from DATETIME(3) NULL;

-- ------------------------------------------------------------------ F9 GST invoices
ALTER TABLE organizations
  ADD COLUMN gst_enabled        BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN gst_rate           DECIMAL(5,2) NOT NULL DEFAULT 18.00,
  ADD COLUMN gst_sac            VARCHAR(10) NOT NULL DEFAULT '999293',     -- commercial training and coaching services
  ADD COLUMN gst_state          VARCHAR(60) NULL,                          -- place of supply, e.g. Telangana
  ADD COLUMN gst_state_code     VARCHAR(2) NULL,                           -- e.g. 36
  ADD COLUMN gst_legal_name     VARCHAR(200) NULL,
  ADD COLUMN invoice_prefix     VARCHAR(12) NULL,
  ADD COLUMN tally_sales_ledger VARCHAR(80) NOT NULL DEFAULT 'Course Fees';

CREATE TABLE tax_invoices (
  id              VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id          VARCHAR(36) NOT NULL,
  payment_id      VARCHAR(36) NOT NULL,
  learner_id      VARCHAR(36) NOT NULL,
  branch_id       VARCHAR(36) NULL,
  invoice_no      VARCHAR(40) NOT NULL,
  fy              VARCHAR(9) NOT NULL,                     -- 2026-27
  seq             INT NOT NULL,
  buyer_name      VARCHAR(200) NOT NULL,
  buyer_gstin     VARCHAR(20) NULL,
  sac             VARCHAR(10) NOT NULL,
  rate            DECIMAL(5,2) NOT NULL,
  taxable         DECIMAL(12,2) NOT NULL,
  cgst            DECIMAL(12,2) NOT NULL DEFAULT 0,
  sgst            DECIMAL(12,2) NOT NULL DEFAULT 0,
  igst            DECIMAL(12,2) NOT NULL DEFAULT 0,
  total           DECIMAL(12,2) NOT NULL,
  place_of_supply VARCHAR(60) NULL,
  issued_at       DATETIME(3) NOT NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_invoice_payment (payment_id),
  UNIQUE KEY uq_invoice_no (org_id, invoice_no),
  UNIQUE KEY uq_invoice_seq (org_id, fy, seq),
  KEY idx_invoice_org (org_id, issued_at),
  CONSTRAINT fk_invoice_payment FOREIGN KEY (payment_id, org_id) REFERENCES payments (id, org_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
