-- Phase 40 (Engage campaigns v2): saved segments over contacts, campaigns sent from an organization's own WhatsApp numbers with a
-- schedule (timezone, repeat), a send rate per number that also respects Meta's daily messaging limit, an editable price list for
-- cost estimates, test sends, pause / resume / retry and link click tracking.
-- The Phase 7 learner campaigns (whatsapp_campaigns / whatsapp_recipients) are left exactly as they are: they address learners and
-- their parents through the server's AiSensy account. These address any contact (wa_contacts) through the organization's own numbers.

-- A saved audience: rules over contact fields, labels, lists, consent and activity. Evaluated when used, so it is always current.
CREATE TABLE wa_segments (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  name        VARCHAR(80) NOT NULL,
  rules       JSON NOT NULL,                                  -- {match: all|any, conditions: [{field, op, value}]}
  created_by  VARCHAR(36) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_wa_seg_name (org_id, name),
  CONSTRAINT fk_wa_seg_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- What Meta charges per delivered template message, entered by the organization from Meta's current price list (nothing is built in).
-- market: an ISO country code (IN, AE, ...) or '*' for every other country.
CREATE TABLE wa_rate_cards (
  id              VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id          VARCHAR(36) NOT NULL,
  market          VARCHAR(3) NOT NULL,
  category        VARCHAR(20) NOT NULL,                       -- MARKETING | UTILITY | AUTHENTICATION
  price           DECIMAL(12,5) NOT NULL,
  currency        VARCHAR(3) NOT NULL,
  effective_from  DATE NOT NULL,
  note            VARCHAR(200) NULL,
  updated_by      VARCHAR(36) NULL,
  updated_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_wa_rate (org_id, market, category, effective_from),
  CONSTRAINT fk_wa_rate_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_wa_rate_cat CHECK (category IN ('MARKETING','UTILITY','AUTHENTICATION')),
  CONSTRAINT chk_wa_rate_price CHECK (price >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE wa_campaigns (
  id                VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id            VARCHAR(36) NOT NULL,
  parent_id         VARCHAR(36) NULL,                         -- a repeating campaign's runs point at the campaign that repeats
  name              VARCHAR(160) NOT NULL,
  connection_id     VARCHAR(36) NULL,                         -- the number it is sent from
  template_id       VARCHAR(36) NULL,
  params            JSON NULL,                                -- one entry per body variable: {type: text|field|link, value, fallback}
  extra             JSON NULL,                                -- {header_url?: media link for a photo/video/document header, button_suffix?: [..] for URL buttons}
  audience          JSON NULL,                                -- {segment_id?, list_ids?, labels?, require_opt_in}
  status            VARCHAR(12) NOT NULL DEFAULT 'draft',
  send_at           DATETIME(3) NULL,                         -- UTC; NULL = as soon as it is launched
  timezone          VARCHAR(40) NOT NULL DEFAULT 'Asia/Kolkata',
  recurrence        VARCHAR(10) NOT NULL DEFAULT 'none',      -- none | daily | weekly | monthly
  repeat_until      DATETIME(3) NULL,
  next_run_at       DATETIME(3) NULL,
  rate_per_minute   INT NOT NULL DEFAULT 60,
  track_links       BOOLEAN NOT NULL DEFAULT TRUE,
  est_recipients    INT NULL,
  est_cost          DECIMAL(14,4) NULL,
  est_currency      VARCHAR(3) NULL,
  total_recipients  INT NOT NULL DEFAULT 0,
  skipped           INT NOT NULL DEFAULT 0,
  waiting_reason    VARCHAR(200) NULL,                        -- e.g. the number's daily limit is used up
  created_by        VARCHAR(36) NULL,
  launched_by       VARCHAR(36) NULL,
  launched_at       DATETIME(3) NULL,
  started_at        DATETIME(3) NULL,
  paused_at         DATETIME(3) NULL,
  finished_at       DATETIME(3) NULL,
  created_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_wa_camp_org (org_id, created_at),
  KEY idx_wa_camp_due (status, send_at),
  KEY idx_wa_camp_next (status, next_run_at),
  CONSTRAINT fk_wa_camp_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_wa_camp_status CHECK (status IN ('draft','scheduled','repeating','running','paused','completed','cancelled','failed')),
  CONSTRAINT chk_wa_camp_rec CHECK (recurrence IN ('none','daily','weekly','monthly')),
  CONSTRAINT chk_wa_camp_rate CHECK (rate_per_minute BETWEEN 1 AND 6000)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row per person per run, frozen when the run starts. Statuses come from WhatsApp's own delivery reports.
CREATE TABLE wa_campaign_recipients (
  id                  BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  org_id              VARCHAR(36) NOT NULL,
  campaign_id         VARCHAR(36) NOT NULL,
  phone               VARCHAR(40) NOT NULL,
  name                VARCHAR(120) NULL,
  params              JSON NULL,
  status              VARCHAR(10) NOT NULL DEFAULT 'pending',  -- pending | sending | sent | delivered | read | failed | skipped | cancelled
  skip_reason         VARCHAR(30) NULL,                        -- opted_out | no_opt_in | invalid_number
  attempts            INT NOT NULL DEFAULT 0,
  claim_token         VARCHAR(36) NULL,
  claimed_at          DATETIME(3) NULL,
  next_attempt_at     DATETIME(3) NULL,
  provider_message_id VARCHAR(190) NULL,
  error               VARCHAR(300) NULL,
  sent_at             DATETIME(3) NULL,
  delivered_at        DATETIME(3) NULL,
  read_at             DATETIME(3) NULL,
  clicked_at          DATETIME(3) NULL,
  clicks              INT NOT NULL DEFAULT 0,
  UNIQUE KEY uq_wa_cr (campaign_id, phone),
  KEY idx_wa_cr_queue (campaign_id, status, next_attempt_at),
  KEY idx_wa_cr_pmid (provider_message_id),
  KEY idx_wa_cr_sent (org_id, sent_at),
  CONSTRAINT fk_wa_cr_camp FOREIGN KEY (campaign_id) REFERENCES wa_campaigns(id) ON DELETE CASCADE,
  CONSTRAINT chk_wa_cr_status CHECK (status IN ('pending','sending','sent','delivered','read','failed','skipped','cancelled'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Tracked links: each campaign link gets a short code; each recipient's copy carries a signed token, so a click is counted once per person.
CREATE TABLE wa_links (
  code         VARCHAR(12) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  campaign_id  VARCHAR(36) NOT NULL,
  url          VARCHAR(1000) NOT NULL,
  clicks       INT NOT NULL DEFAULT 0,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_wa_links_camp (campaign_id),
  CONSTRAINT fk_wa_links_camp FOREIGN KEY (campaign_id) REFERENCES wa_campaigns(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
