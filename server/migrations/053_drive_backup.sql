-- Phase 47: nightly backup of uploaded files to the platform owner's Google Drive.
-- One row of settings (the connected account and its folder) and one row per file copied. Adds tables only.
CREATE TABLE drive_backup (
  id               TINYINT NOT NULL PRIMARY KEY,
  refresh_token    TEXT NULL,                    -- sealed (AES-256-GCM, see engage/secrets.ts); NULL when not connected
  account_email    VARCHAR(255) NULL,
  folder_id        VARCHAR(128) NULL,
  connected_at     DATETIME(3) NULL,
  connected_by     VARCHAR(36) NULL,
  oauth_state      VARCHAR(64) NULL,             -- sha256 of the state sent to Google while a connect is in progress
  oauth_state_until DATETIME(3) NULL,
  running_until    DATETIME(3) NULL,             -- a run holds this lease so two servers never run at once
  last_run_at      DATETIME(3) NULL,
  last_ok_at       DATETIME(3) NULL,
  last_result      TEXT NULL,
  last_error       VARCHAR(500) NULL,
  CONSTRAINT chk_drive_backup_one CHECK (id = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
INSERT INTO drive_backup (id) VALUES (1);

CREATE TABLE drive_backup_items (
  source           VARCHAR(10) NOT NULL,         -- files | wa_media
  source_id        VARCHAR(36) NOT NULL,
  status           VARCHAR(8) NOT NULL DEFAULT 'ok',   -- ok: copied and checked | failed: will be tried again after next_try_at
  drive_file_id    VARCHAR(128) NULL,
  size_bytes       BIGINT NULL,
  md5              CHAR(32) NULL,                -- what Google reported back; matched the original
  attempts         INT NOT NULL DEFAULT 0,       -- failed tries so far (a failing file waits longer each time, so it never blocks the rest)
  last_error       VARCHAR(300) NULL,
  next_try_at      DATETIME(3) NULL,
  backed_up_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (source, source_id),
  KEY idx_drive_item_status (status, next_try_at),
  CONSTRAINT chk_drive_item_source CHECK (source IN ('files','wa_media')),
  CONSTRAINT chk_drive_item_status CHECK (status IN ('ok','failed'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
