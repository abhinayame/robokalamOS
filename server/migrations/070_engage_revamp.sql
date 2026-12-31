-- Phase 62: WhatsApp Engage revamp (AiSensy / Cheerio-style tools in our own design).

-- Opt-in / opt-out keywords and replies, welcome and away auto-replies, monthly spend budget (per organization).
ALTER TABLE wa_engage_settings
  ADD COLUMN optout_keywords VARCHAR(500) NULL,          -- extra words, comma separated (STOP etc. always work)
  ADD COLUMN optin_keywords  VARCHAR(500) NULL,
  ADD COLUMN optout_reply    VARCHAR(600) NULL,          -- sent once after someone opts out (they just wrote to us, so the chat window is open)
  ADD COLUMN optin_reply     VARCHAR(600) NULL,
  ADD COLUMN welcome_on      TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN welcome_text    VARCHAR(1000) NULL,         -- first message from a new contact, when no bot answered
  ADD COLUMN away_on         TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN away_text       VARCHAR(1000) NULL,         -- outside office hours, when no bot answered
  ADD COLUMN auto_gap_hours  INT NOT NULL DEFAULT 12,    -- at most one auto-reply of a kind per person in this many hours
  ADD COLUMN budget_monthly  DECIMAL(12,2) NULL,         -- estimated monthly spend alert (in the rate card currency)
  ADD COLUMN budget_alerted  CHAR(7) NULL;               -- YYYY-MM the alert was sent for

CREATE TABLE wa_auto_reply_log (
  id       BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  org_id   VARCHAR(36) NOT NULL,
  phone    VARCHAR(40) NOT NULL,
  kind     VARCHAR(10) NOT NULL,                         -- welcome | away | optout | optin
  sent_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_auto_reply (org_id, phone, kind, sent_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- What Meta reports for each message it may bill (from the "pricing" part of status webhooks). Real Meta data, not an estimate.
CREATE TABLE wa_billing_events (
  provider_message_id VARCHAR(190) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  phone        VARCHAR(40) NULL,
  category     VARCHAR(30) NOT NULL,                     -- marketing | utility | authentication | service | ...
  billable     TINYINT(1) NOT NULL,
  pricing_type VARCHAR(40) NULL,                         -- regular | free_customer_service | free_entry_point ...
  model        VARCHAR(10) NULL,                         -- PMP (per message) | CBP (older per conversation)
  at           DATETIME(3) NOT NULL,
  KEY idx_billing_org (org_id, at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- API campaigns: a named template that other systems send through the API, with its own report.
CREATE TABLE wa_api_campaigns (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  name        VARCHAR(60) NOT NULL,
  template_id VARCHAR(36) NOT NULL,
  status      VARCHAR(10) NOT NULL DEFAULT 'live',       -- live | paused
  created_by  VARCHAR(36) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_api_campaign (org_id, name),
  CONSTRAINT fk_api_campaign_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_api_campaign_status CHECK (status IN ('live','paused'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE wa_api_campaign_sends (
  id          BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  campaign_id VARCHAR(36) NOT NULL,
  org_id      VARCHAR(36) NOT NULL,
  phone       VARCHAR(40) NOT NULL,
  provider_message_id VARCHAR(190) NULL,
  ok          TINYINT(1) NOT NULL,
  error       VARCHAR(300) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_api_sends (campaign_id, created_at),
  KEY idx_api_sends_msg (provider_message_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- E-mail campaigns to Engage contacts (sent through the existing e-mail outbox: unsubscribe links and opt-outs apply).
CREATE TABLE engage_email_campaigns (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  name        VARCHAR(80) NOT NULL,
  subject     VARCHAR(200) NOT NULL,
  body        TEXT NOT NULL,
  button_label VARCHAR(40) NULL,
  button_url  VARCHAR(500) NULL,
  label       VARCHAR(30) NULL,                          -- only contacts with this label (NULL = everyone with an e-mail)
  opted_in_only TINYINT(1) NOT NULL DEFAULT 1,
  status      VARCHAR(10) NOT NULL DEFAULT 'draft',      -- draft | sent
  queued      INT NOT NULL DEFAULT 0,
  skipped     INT NOT NULL DEFAULT 0,
  created_by  VARCHAR(36) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  sent_at     DATETIME(3) NULL,
  KEY idx_email_campaign_org (org_id, created_at),
  CONSTRAINT fk_email_campaign_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_email_campaign_status CHECK (status IN ('draft','sent'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
