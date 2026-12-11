-- Phase 51: features other WhatsApp platforms (AiSensy, Gallabox, WATI) offer, done within Meta's rules.
-- One row per organization: when marketing may be sent, how often one person may get marketing, and the satisfaction survey.
CREATE TABLE wa_engage_settings (
  org_id          VARCHAR(36) NOT NULL PRIMARY KEY,
  quiet_on        TINYINT(1) NOT NULL DEFAULT 0,          -- no marketing campaign messages between quiet_from and quiet_to
  quiet_from      CHAR(5) NOT NULL DEFAULT '21:00',
  quiet_to        CHAR(5) NOT NULL DEFAULT '09:00',
  quiet_tz        VARCHAR(40) NOT NULL DEFAULT 'Asia/Kolkata',
  freq_cap        INT NULL,                               -- at most this many marketing campaign messages per person ...
  freq_days       INT NOT NULL DEFAULT 7,                 -- ... in this many days (NULL cap = no limit)
  meta_rest_days  INT NOT NULL DEFAULT 7,                 -- after Meta declines a marketing message to someone (error 131049), skip them this long
  csat_on         TINYINT(1) NOT NULL DEFAULT 0,          -- ask "How did we do?" when a chat is resolved
  csat_question   VARCHAR(300) NULL,
  updated_by      VARCHAR(36) NULL,
  updated_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_wa_es_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Satisfaction surveys sent when a chat was resolved, and the answer.
CREATE TABLE wa_csat (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  phone        VARCHAR(40) NOT NULL,
  agent_id     VARCHAR(36) NULL,                          -- who the chat was assigned to when it was resolved
  resolved_by  VARCHAR(36) NULL,
  asked_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  answered_at  DATETIME(3) NULL,
  score        TINYINT NULL,                              -- 1 not good, 2 okay, 3 great
  KEY idx_wa_csat_org (org_id, asked_at),
  KEY idx_wa_csat_phone (org_id, phone, asked_at),
  CONSTRAINT fk_wa_csat_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_wa_csat_score CHECK (score IS NULL OR score BETWEEN 1 AND 3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
