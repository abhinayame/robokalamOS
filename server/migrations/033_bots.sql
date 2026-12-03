-- Phase 31: no-code WhatsApp bot builder, conversation log and team inbox. Additive.
CREATE TABLE wa_flows (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  name          VARCHAR(120) NOT NULL,
  description   VARCHAR(300) NULL,
  trigger_type  VARCHAR(16) NOT NULL DEFAULT 'keyword',     -- keyword | first_message | ad | fallback
  keywords      TEXT NULL,                                  -- JSON array of words / phrases
  match_mode    VARCHAR(8) NOT NULL DEFAULT 'exact',        -- exact | contains
  definition    MEDIUMTEXT NOT NULL,                        -- JSON: { steps: [...] }
  active        BOOLEAN NOT NULL DEFAULT FALSE,
  priority      INT NOT NULL DEFAULT 0,
  template_key  VARCHAR(40) NULL,
  runs          INT NOT NULL DEFAULT 0,
  created_by    VARCHAR(36) NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_flows_org (org_id, active, priority)
);

-- Where each person is inside a bot (one active flow per phone).
CREATE TABLE wa_flow_sessions (
  phone       VARCHAR(20) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  flow_id     VARCHAR(36) NOT NULL,
  step_id     VARCHAR(40) NOT NULL,
  vars        TEXT NOT NULL,
  tries       TINYINT NOT NULL DEFAULT 0,
  updated_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
);

-- Everyone who messages the business number: first seen, last message, and whether a person has taken over (bots paused).
CREATE TABLE wa_contacts (
  org_id        VARCHAR(36) NOT NULL,
  phone         VARCHAR(20) NOT NULL,
  name          VARCHAR(80) NULL,
  first_seen_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_in_at    DATETIME(3) NULL,
  paused_until  DATETIME(3) NULL,
  unread        INT NOT NULL DEFAULT 0,
  PRIMARY KEY (org_id, phone),
  KEY idx_contacts_last (org_id, last_in_at)
);

-- The conversation, both ways (bot replies, team replies, what people sent) for the team inbox.
CREATE TABLE wa_conversation (
  id          BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  phone       VARCHAR(20) NOT NULL,
  direction   VARCHAR(3) NOT NULL,                          -- in | out
  body        TEXT NOT NULL,
  flow_id     VARCHAR(36) NULL,
  by_user_id  VARCHAR(36) NULL,                             -- a team member who replied by hand
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_conv_phone (org_id, phone, id)
);
