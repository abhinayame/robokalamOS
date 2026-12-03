-- Phase 38 (Engage core): each organization connects its own WhatsApp Business numbers, messages are routed by the number they
-- arrive on, every outgoing chat message has a delivery status, templates are created / synced with Meta, and opt-in is recorded.

INSERT INTO permissions (id, code, description) VALUES
  (UUID(), 'engage:read', 'See WhatsApp Engage: overview, numbers, templates'),
  (UUID(), 'engage:manage', 'Connect WhatsApp numbers and create or sync message templates');
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON (p.code = 'engage:read' AND r.code IN ('super_admin','org_admin','branch_admin','counsellor'))
  OR (p.code = 'engage:manage' AND r.code IN ('super_admin','org_admin'));

-- A WhatsApp Business number an organization has connected. Tokens are stored encrypted (AES-256-GCM) and never leave the server.
CREATE TABLE wa_connections (
  id               VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id           VARCHAR(36) NOT NULL,
  provider         VARCHAR(12) NOT NULL DEFAULT 'meta',       -- meta | aisensy
  label            VARCHAR(80) NOT NULL,
  waba_id          VARCHAR(30) NULL,                          -- WhatsApp Business Account id
  phone_number_id  VARCHAR(30) NULL,                          -- Meta's id for the number (messages are routed by it)
  display_phone    VARCHAR(30) NULL,
  verified_name    VARCHAR(120) NULL,
  token_enc        TEXT NULL,                                 -- access token (system user), encrypted
  app_secret_enc   TEXT NULL,                                 -- the customer's own Meta app secret (webhook signatures), encrypted
  verify_token     VARCHAR(64) NULL,                          -- for Meta's webhook subscription check on this connection's URL
  status           VARCHAR(14) NOT NULL DEFAULT 'connected',  -- connected | error | disconnected
  is_default       BOOLEAN NOT NULL DEFAULT FALSE,
  quality_rating   VARCHAR(12) NULL,                          -- GREEN | YELLOW | RED | UNKNOWN
  messaging_tier   VARCHAR(30) NULL,                          -- e.g. TIER_1K
  name_status      VARCHAR(30) NULL,                          -- display name approval
  verification     VARCHAR(30) NULL,                          -- code verification / business verification as Meta reports it
  token_expires_at DATETIME(3) NULL,
  last_check_at    DATETIME(3) NULL,
  last_error       VARCHAR(300) NULL,
  last_webhook_at  DATETIME(3) NULL,
  created_by       VARCHAR(36) NULL,
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  live_phone_id    VARCHAR(30) AS (IF(status = 'disconnected', NULL, phone_number_id)) VIRTUAL,
  UNIQUE KEY uq_wa_conn_phone (live_phone_id),                -- one live owner per number across the platform
  KEY idx_wa_conn_org (org_id, status),
  CONSTRAINT fk_wa_conn_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_wa_conn_provider CHECK (provider IN ('meta','aisensy')),
  CONSTRAINT chk_wa_conn_status CHECK (status IN ('connected','error','disconnected'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The number a person last wrote to (replies go out from it), and each chat message's delivery state.
ALTER TABLE wa_contacts ADD COLUMN connection_id VARCHAR(36) NULL, ADD COLUMN opted_in_at DATETIME(3) NULL;
ALTER TABLE wa_conversation
  ADD COLUMN connection_id VARCHAR(36) NULL,
  ADD COLUMN provider_message_id VARCHAR(190) NULL,
  ADD COLUMN status VARCHAR(10) NULL,                         -- out: queued | sent | delivered | read | failed  (in: NULL)
  ADD COLUMN status_at DATETIME(3) NULL,
  ADD COLUMN delivered_at DATETIME(3) NULL,
  ADD COLUMN read_at DATETIME(3) NULL,
  ADD COLUMN error VARCHAR(300) NULL,
  ADD KEY idx_conv_provider (provider_message_id),
  ADD KEY idx_conv_org_time (org_id, created_at);

-- Templates: what Meta knows about each one (status, category, language, the parts), so they can be created and synced from here.
ALTER TABLE whatsapp_templates
  ADD COLUMN connection_id VARCHAR(36) NULL,
  ADD COLUMN meta_template_id VARCHAR(40) NULL,
  ADD COLUMN language VARCHAR(10) NULL,
  ADD COLUMN category VARCHAR(20) NULL,                       -- MARKETING | UTILITY | AUTHENTICATION
  ADD COLUMN components JSON NULL,
  ADD COLUMN meta_status VARCHAR(20) NULL,                    -- APPROVED | PENDING | REJECTED | PAUSED | DISABLED | ...
  ADD COLUMN rejection_reason VARCHAR(300) NULL,
  ADD COLUMN quality VARCHAR(20) NULL,
  ADD COLUMN synced_at DATETIME(3) NULL,
  ADD KEY idx_wat_meta (meta_template_id);

-- Every opt-in and opt-out, with where it came from and why (the current state is the latest row).
CREATE TABLE wa_consents (
  id          BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  phone       VARCHAR(40) NOT NULL,
  status      VARCHAR(10) NOT NULL,                           -- opt_in | opt_out
  source      VARCHAR(40) NOT NULL,                           -- whatsapp_keyword | website_form | import | staff | ad | api
  purpose     VARCHAR(120) NULL,
  note        VARCHAR(300) NULL,
  by_user_id  VARCHAR(36) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_consent_phone (org_id, phone, id),
  CONSTRAINT fk_consent_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_consent_status CHECK (status IN ('opt_in','opt_out'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
