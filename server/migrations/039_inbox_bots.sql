-- Phase 37: voice notes and photos in the inbox (with transcripts), bot A/B tests, bot versions (undo), bots started by staff,
-- and bots in Telugu and Hindi.

-- Photos, voice notes, videos and documents people send on WhatsApp. Kept in the database like other files; staff open them from the inbox.
CREATE TABLE wa_media (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  phone         VARCHAR(40) NOT NULL,
  kind          VARCHAR(10) NOT NULL,                     -- image | audio | video | document | sticker
  mime_type     VARCHAR(100) NOT NULL,
  size_bytes    INT NOT NULL,
  file_name     VARCHAR(200) NULL,
  data          LONGBLOB NULL,                            -- NULL when the download failed (the message still shows)
  transcript    TEXT NULL,                                -- voice notes: what was said
  transcript_lang VARCHAR(10) NULL,
  status        VARCHAR(12) NOT NULL DEFAULT 'stored',    -- stored | transcribed | failed | too_big
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_media_phone (org_id, phone, created_at),
  CONSTRAINT fk_wamedia_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_wamedia_kind CHECK (kind IN ('image','audio','video','document','sticker')),
  CONSTRAINT chk_wamedia_status CHECK (status IN ('stored','transcribed','failed','too_big'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE wa_conversation ADD COLUMN media_id VARCHAR(36) NULL;

-- Languages: the language a bot speaks, and the one each person last wrote in (or chose).
ALTER TABLE wa_flows ADD COLUMN lang VARCHAR(5) NOT NULL DEFAULT 'en';
ALTER TABLE wa_contacts ADD COLUMN lang VARCHAR(5) NULL;

-- A/B test: a second version of the bot (B) that a share of new conversations get; each conversation keeps its version.
ALTER TABLE wa_flows
  ADD COLUMN ab_definition MEDIUMTEXT NULL,
  ADD COLUMN ab_split TINYINT NOT NULL DEFAULT 0,          -- % of new conversations that get B (0 = no test)
  ADD COLUMN ab_started_at DATETIME(3) NULL;
ALTER TABLE wa_flow_sessions ADD COLUMN variant CHAR(1) NULL;
ALTER TABLE wa_flow_events ADD COLUMN variant CHAR(1) NULL;

-- Every saved version of a bot, so a change can be undone.
CREATE TABLE wa_flow_versions (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  flow_id       VARCHAR(36) NOT NULL,
  version       INT NOT NULL,
  name          VARCHAR(120) NOT NULL,
  trigger_type  VARCHAR(16) NOT NULL,
  keywords      TEXT NULL,
  match_mode    VARCHAR(8) NOT NULL,
  priority      INT NOT NULL,
  lang          VARCHAR(5) NOT NULL DEFAULT 'en',
  definition    MEDIUMTEXT NOT NULL,
  note          VARCHAR(120) NULL,                        -- why it was kept: "Before edit", "Before restore", "Before A/B winner"
  created_by    VARCHAR(36) NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_flow_version (flow_id, version),
  KEY idx_versions_flow (flow_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
