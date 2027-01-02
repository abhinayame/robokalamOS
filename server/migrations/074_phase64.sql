-- Phase 64: cloud calling with AI call summaries, Meta Lead Ads, EMI offers, parent–teacher meetings,
-- AI lesson plans, term report cards, database backups in Google Drive, and owner alerts.
-- Only new tables and new nullable / defaulted columns: existing rows and behaviour are unchanged.

-- 1-2. Cloud calling (Exotel). The API token is stored sealed (same sealing as WhatsApp tokens) and never returned.
CREATE TABLE call_settings (
  org_id            VARCHAR(36) NOT NULL PRIMARY KEY,
  provider          VARCHAR(12) NOT NULL DEFAULT 'exotel',
  account_sid       VARCHAR(80) NULL,
  api_key           VARCHAR(120) NULL,
  api_token_sealed  TEXT NULL,
  subdomain         VARCHAR(80) NOT NULL DEFAULT 'api.exotel.com',
  caller_id         VARCHAR(20) NULL,                  -- the ExoPhone families see
  record_calls      TINYINT(1) NOT NULL DEFAULT 1,
  summaries_on      TINYINT(1) NOT NULL DEFAULT 0,     -- AI summaries of recorded calls (needs a consent line in the greeting)
  webhook_token     VARCHAR(64) NOT NULL,              -- secret part of the status / incoming-call URLs given to Exotel
  updated_by        VARCHAR(36) NULL,
  updated_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_call_settings_token (webhook_token),
  CONSTRAINT fk_call_settings_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_call_provider CHECK (provider IN ('exotel'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE calls (
  id               VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id           VARCHAR(36) NOT NULL,
  learner_id       VARCHAR(36) NULL,
  user_id          VARCHAR(36) NULL,                   -- the counsellor on the call
  direction        VARCHAR(8) NOT NULL,                -- outbound | inbound
  provider         VARCHAR(12) NOT NULL DEFAULT 'exotel',
  provider_sid     VARCHAR(80) NULL,
  customer_phone   VARCHAR(20) NOT NULL,
  agent_phone      VARCHAR(20) NULL,
  status           VARCHAR(16) NOT NULL DEFAULT 'queued',   -- queued | in-progress | completed | busy | no-answer | failed | canceled | missed
  duration_sec     INT NULL,
  recording_url    VARCHAR(1000) NULL,
  started_at       DATETIME(3) NULL,
  ended_at         DATETIME(3) NULL,
  logged_at        DATETIME(3) NULL,                   -- written to the lead's timeline (once)
  summary_state    VARCHAR(12) NULL,                   -- pending | done | failed | skipped
  summary          TEXT NULL,                          -- JSON: summary, objection, next_step, follow_up_days
  summary_error    VARCHAR(300) NULL,
  summary_tries    TINYINT NOT NULL DEFAULT 0,
  follow_up_id     VARCHAR(36) NULL,
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_calls_sid (provider, provider_sid),
  KEY idx_calls_learner (learner_id, created_at),
  KEY idx_calls_org (org_id, created_at),
  KEY idx_calls_summary (summary_state, updated_at),
  CONSTRAINT fk_calls_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_calls_direction CHECK (direction IN ('outbound','inbound'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. Meta Lead Ads: each lead id is handled once.
CREATE TABLE lead_ad_events (
  leadgen_id   VARCHAR(64) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  page_id      VARCHAR(64) NULL,
  form_id      VARCHAR(64) NULL,
  ad_id        VARCHAR(64) NULL,
  status       VARCHAR(12) NOT NULL DEFAULT 'received',  -- received | created | failed | skipped
  learner_id   VARCHAR(36) NULL,
  error        VARCHAR(300) NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_lead_ad_org (org_id, created_at),
  CONSTRAINT fk_lead_ad_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Settings for this phase, one row per organization.
CREATE TABLE org_p64_settings (
  org_id                  VARCHAR(36) NOT NULL PRIMARY KEY,
  lead_ads_on             TINYINT(1) NOT NULL DEFAULT 0,
  lead_ads_page_id        VARCHAR(64) NULL,            -- the Facebook Page whose lead forms come here
  lead_ads_template_id    VARCHAR(36) NULL,            -- approved WhatsApp template sent to each new Lead Ads lead (first variable = parent's name)
  emi_on                  TINYINT(1) NOT NULL DEFAULT 0,
  emi_note                VARCHAR(300) NULL,
  ptm_minutes             SMALLINT NOT NULL DEFAULT 15,
  ptm_template_id         VARCHAR(36) NULL,            -- approved template for meeting reminders and notes outside the 24-hour window
  report_template_id      VARCHAR(36) NULL,            -- approved template for term report cards outside the 24-hour window
  alerts_on               TINYINT(1) NOT NULL DEFAULT 0,
  alert_refund_over       DECIMAL(12,2) NULL,          -- a single refund above this
  alert_collection_drop   TINYINT NULL,                -- a branch's last 7 days below its 4-week weekly average by this %
  alert_cancels           TINYINT NULL,                -- a trainer with this many cancelled classes in 7 days
  alert_complaints        TINYINT NULL,                -- this many inbox chats tagged "complaint" in a day
  alert_phones            VARCHAR(300) NULL,           -- owner WhatsApp numbers, comma separated
  alert_template_id       VARCHAR(36) NULL,            -- approved template for alerts outside the 24-hour window
  updated_at              DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_p64_settings_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. EMI offers shown to families (indicative; the lender's figures at checkout are final) and the gateway method of each online payment.
CREATE TABLE emi_offers (
  id               VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id           VARCHAR(36) NOT NULL,
  label            VARCHAR(80) NOT NULL,               -- e.g. "No-cost EMI on credit cards"
  months           TINYINT NOT NULL,
  annual_rate_pct  DECIMAL(5,2) NOT NULL DEFAULT 0,    -- 0 = no-cost EMI
  processing_fee   DECIMAL(10,2) NOT NULL DEFAULT 0,
  min_amount       DECIMAL(12,2) NOT NULL DEFAULT 0,
  active           TINYINT(1) NOT NULL DEFAULT 1,
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_emi_org (org_id, active),
  CONSTRAINT fk_emi_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_emi_months CHECK (months BETWEEN 2 AND 60),
  CONSTRAINT chk_emi_rate CHECK (annual_rate_pct >= 0 AND annual_rate_pct <= 60)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE payments ADD COLUMN gateway_method VARCHAR(20) NULL;   -- Razorpay's method: card, upi, emi, cardless_emi, paylater…

-- 5. Parent–teacher meetings
CREATE TABLE ptm_slots (
  id               VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id           VARCHAR(36) NOT NULL,
  teacher_user_id  VARCHAR(36) NOT NULL,
  starts_at        DATETIME(3) NOT NULL,
  ends_at          DATETIME(3) NOT NULL,
  mode             VARCHAR(10) NOT NULL DEFAULT 'in_person',   -- in_person | online
  location         VARCHAR(255) NULL,
  meeting_url      VARCHAR(1000) NULL,
  status           VARCHAR(10) NOT NULL DEFAULT 'open',        -- open | booked | cancelled
  created_by       VARCHAR(36) NOT NULL,
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_ptm_slot (teacher_user_id, starts_at),
  KEY idx_ptm_slots_org (org_id, starts_at),
  CONSTRAINT fk_ptm_slot_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_ptm_mode CHECK (mode IN ('in_person','online')),
  CONSTRAINT chk_ptm_status CHECK (status IN ('open','booked','cancelled')),
  CONSTRAINT chk_ptm_times CHECK (ends_at > starts_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE ptm_bookings (
  id               VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id           VARCHAR(36) NOT NULL,
  slot_id          VARCHAR(36) NOT NULL,
  learner_id       VARCHAR(36) NOT NULL,
  parent_id        VARCHAR(36) NOT NULL,
  status           VARCHAR(10) NOT NULL DEFAULT 'booked',      -- booked | cancelled | done | no_show
  active_slot      VARCHAR(36) GENERATED ALWAYS AS (IF(status IN ('booked','done','no_show'), slot_id, NULL)) STORED,
  parent_note      VARCHAR(500) NULL,
  progress_note    VARCHAR(1500) NULL,
  next_course_id   VARCHAR(36) NULL,
  reminded_at      DATETIME(3) NULL,
  summary_sent_at  DATETIME(3) NULL,
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_ptm_active_slot (active_slot),                 -- one family per slot
  KEY idx_ptm_book_learner (learner_id),
  CONSTRAINT fk_ptm_book_slot FOREIGN KEY (slot_id) REFERENCES ptm_slots(id),
  CONSTRAINT chk_ptm_book_status CHECK (status IN ('booked','cancelled','done','no_show'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. AI lesson plans (kept so trainers can reuse and print them)
CREATE TABLE lesson_plans (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  batch_id     VARCHAR(36) NOT NULL,
  topic        VARCHAR(200) NOT NULL,
  plan         MEDIUMTEXT NOT NULL,                  -- JSON
  created_by   VARCHAR(36) NOT NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_lesson_plans_batch (batch_id, created_at),
  CONSTRAINT fk_lesson_plans_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. Term report cards: the trainer's note for the term, and each send
CREATE TABLE term_report_notes (
  learner_id   VARCHAR(36) NOT NULL,
  from_month   CHAR(7) NOT NULL,
  to_month     CHAR(7) NOT NULL,
  org_id       VARCHAR(36) NOT NULL,
  note         VARCHAR(1500) NOT NULL,
  written_by   VARCHAR(36) NOT NULL,
  updated_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (learner_id, from_month, to_month),
  CONSTRAINT fk_term_note_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE term_report_sends (
  learner_id   VARCHAR(36) NOT NULL,
  from_month   CHAR(7) NOT NULL,
  to_month     CHAR(7) NOT NULL,
  org_id       VARCHAR(36) NOT NULL,
  channel      VARCHAR(10) NOT NULL,                 -- whatsapp | template | email
  sent_by      VARCHAR(36) NULL,
  sent_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (learner_id, from_month, to_month)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8. A copy of each database backup in the platform owner's Google Drive, and the monthly backup e-mail
ALTER TABLE db_backups ADD COLUMN drive_file_id VARCHAR(128) NULL, ADD COLUMN drive_error VARCHAR(500) NULL;
CREATE TABLE backup_report_sends (
  month      CHAR(7) NOT NULL PRIMARY KEY,
  sent_to    VARCHAR(500) NOT NULL,
  sent_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 9. Owner alerts (each event once)
CREATE TABLE owner_alerts (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  kind        VARCHAR(20) NOT NULL,                  -- refund | collections | cancels | complaints
  dedupe_key  VARCHAR(190) NOT NULL,
  title       VARCHAR(200) NOT NULL,
  body        VARCHAR(1000) NULL,
  link        VARCHAR(300) NULL,
  whatsapp    VARCHAR(12) NULL,                      -- session | template | none
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_owner_alert (org_id, dedupe_key),
  KEY idx_owner_alerts (org_id, created_at),
  CONSTRAINT fk_owner_alert_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
