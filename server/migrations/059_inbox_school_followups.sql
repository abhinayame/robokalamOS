-- Phase 53: follow-ups after starting a chat, school workshops (real free dates, quote with a Razorpay link, report afterwards),
-- scheduled messages, pinned templates, QR-code chats, who may start chats and a daily limit. Additive only.

-- ------------------------------------------------------------------ who may start chats with new numbers (12)
INSERT INTO permissions (id, code, description) VALUES
  (UUID(), 'inbox:start_chat', 'Start a WhatsApp chat with a new number from the team inbox');
-- everyone who manages the inbox today keeps the button; an admin can take it away per role
INSERT INTO role_permissions (role_id, permission_id)
  SELECT DISTINCT rp.role_id, p2.id FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id AND p.code = 'crm:manage'
  JOIN permissions p2 ON p2.code = 'inbox:start_chat'
  ON DUPLICATE KEY UPDATE role_id = rp.role_id;

-- per organization: an admin can switch it off for one person, or give one person a different daily limit
CREATE TABLE inbox_member_rules (
  org_id       VARCHAR(36) NOT NULL,
  user_id      VARCHAR(36) NOT NULL,
  can_start    TINYINT(1) NOT NULL DEFAULT 1,
  daily_cap    INT NULL,                         -- overrides the organization's limit for this person
  updated_by   VARCHAR(36) NULL,
  updated_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (org_id, user_id),
  CONSTRAINT fk_imr_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_imr_cap CHECK (daily_cap IS NULL OR daily_cap BETWEEN 1 AND 1000)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------ daily limit per person (13)
ALTER TABLE wa_engage_settings
  ADD COLUMN new_chat_daily_cap INT NULL;      -- at most this many new chats per team member per day (NULL = no limit)

-- ------------------------------------------------------------------ every chat a team member started (2, 7, 13)
CREATE TABLE wa_chat_starts (
  id              VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id          VARCHAR(36) NOT NULL,
  phone           VARCHAR(40) NOT NULL,
  user_id         VARCHAR(36) NOT NULL,
  template_id     VARCHAR(36) NULL,
  provider_message_id VARCHAR(190) NULL,       -- the template's WhatsApp message id: delivered / read come from Meta
  created_contact TINYINT(1) NOT NULL DEFAULT 0,
  follow_up_at    DATETIME(3) NULL,            -- remind the sender then, if they have not replied
  follow_up_state VARCHAR(10) NULL,            -- waiting | due | done | replied
  replied_at      DATETIME(3) NULL,            -- their first message after this start
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_starts_user (org_id, user_id, created_at),
  KEY idx_starts_phone (org_id, phone, created_at),
  KEY idx_starts_follow (follow_up_state, follow_up_at),
  CONSTRAINT fk_starts_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_starts_follow CHECK (follow_up_state IS NULL OR follow_up_state IN ('waiting','due','done','replied'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------ pinned templates per person (8)
CREATE TABLE wa_template_pins (
  user_id      VARCHAR(36) NOT NULL,
  org_id       VARCHAR(36) NOT NULL,
  template_id  VARCHAR(36) NOT NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (user_id, template_id),
  KEY idx_pins_org (org_id, user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------ scheduled messages (6)
CREATE TABLE wa_scheduled_messages (
  id              VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id          VARCHAR(36) NOT NULL,
  phone           VARCHAR(40) NOT NULL,
  user_id         VARCHAR(36) NOT NULL,
  kind            VARCHAR(10) NOT NULL,        -- text (only if the 24-hour window is open when it is due) | template
  body            VARCHAR(4000) NULL,
  template_id     VARCHAR(36) NULL,
  params          JSON NULL,
  header_url      VARCHAR(1000) NULL,
  button_suffix   JSON NULL,
  send_at         DATETIME(3) NOT NULL,
  status          VARCHAR(10) NOT NULL DEFAULT 'scheduled',   -- scheduled | sending | sent | failed | cancelled
  error           VARCHAR(300) NULL,
  sent_at         DATETIME(3) NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_sched_due (status, send_at),
  KEY idx_sched_phone (org_id, phone, status),
  CONSTRAINT fk_sched_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_sched_kind CHECK (kind IN ('text','template')),
  CONSTRAINT chk_sched_status CHECK (status IN ('scheduled','sending','sent','failed','cancelled'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------ QR / click-to-chat: which chats a poster started (3)
ALTER TABLE chat_links
  ADD COLUMN ref_tag   VARCHAR(12) NULL,       -- put in the ready message as "(ref XXXX)" so the chat is matched to this link
  ADD COLUMN opt_in    TINYINT(1) NOT NULL DEFAULT 0,   -- the poster says people will get WhatsApp updates: their first message is recorded as consent
  ADD COLUMN label     VARCHAR(30) NULL;       -- label put on contacts who start a chat from it
CREATE TABLE chat_link_starts (
  id         BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  link_id    VARCHAR(36) NOT NULL,
  org_id     VARCHAR(36) NOT NULL,
  phone      VARCHAR(40) NOT NULL,
  at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_cls (link_id, phone),
  KEY idx_cls_org (org_id, at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------ school workshops (4, 9, 10, 11)
CREATE TABLE workshop_settings (
  org_id        VARCHAR(36) NOT NULL PRIMARY KEY,
  days          VARCHAR(20) NOT NULL DEFAULT '1,2,3,4,5,6',   -- weekdays workshops can run, 0 = Sunday
  per_day       INT NOT NULL DEFAULT 1,                       -- workshops the team can run on one day (trainer teams)
  lead_days     INT NOT NULL DEFAULT 3,                       -- earliest offered date is this many days ahead
  horizon_days  INT NOT NULL DEFAULT 45,                      -- latest offered date
  updated_by    VARCHAR(36) NULL,
  updated_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_ws_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_ws_nums CHECK (per_day BETWEEN 1 AND 50 AND lead_days BETWEEN 0 AND 60 AND horizon_days BETWEEN 7 AND 180)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE school_workshops (
  id                   VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id               VARCHAR(36) NOT NULL,
  partner_id           VARCHAR(36) NULL,          -- the school, if it is a partner school
  phone                VARCHAR(40) NULL,          -- the WhatsApp chat with the school
  contact_name         VARCHAR(120) NULL,
  school_name          VARCHAR(200) NOT NULL,
  classes              VARCHAR(60) NULL,
  students_est         VARCHAR(40) NULL,          -- what the school said, e.g. "200 to 400"
  workshop_date        DATE NULL,
  trainer_id           VARCHAR(36) NULL,
  status               VARCHAR(10) NOT NULL DEFAULT 'requested',   -- requested | confirmed | done | cancelled
  source               VARCHAR(10) NOT NULL DEFAULT 'staff',       -- bot | staff
  notes                VARCHAR(1000) NULL,
  -- quote, entered by the team (never invented)
  price_per_student_paise BIGINT NULL,
  students_quoted      INT NULL,
  quote_total_paise    BIGINT NULL,
  quote_note           VARCHAR(500) NULL,
  quote_sent_at        DATETIME(3) NULL,
  provider_link_id     VARCHAR(80) NULL,
  pay_url              VARCHAR(300) NULL,
  pay_status           VARCHAR(10) NOT NULL DEFAULT 'none',        -- none | link_sent | paid | expired  (paid only from Razorpay's webhook)
  paid_paise           BIGINT NULL,
  provider_payment_id  VARCHAR(80) NULL,
  paid_at              DATETIME(3) NULL,
  -- report after the workshop
  students_attended    INT NULL,
  certificates_issued  INT NULL,
  report_note          VARCHAR(1000) NULL,
  report_photos        JSON NULL,
  report_sent_at       DATETIME(3) NULL,
  created_by           VARCHAR(36) NULL,
  created_at           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_sw_link (provider_link_id),
  KEY idx_sw_date (org_id, workshop_date, status),
  KEY idx_sw_phone (org_id, phone),
  KEY idx_sw_partner (org_id, partner_id),
  CONSTRAINT fk_sw_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_sw_status CHECK (status IN ('requested','confirmed','done','cancelled')),
  CONSTRAINT chk_sw_pay CHECK (pay_status IN ('none','link_sent','paid','expired'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- the school a chat belongs to (4)
ALTER TABLE wa_contacts ADD COLUMN partner_id VARCHAR(36) NULL;
