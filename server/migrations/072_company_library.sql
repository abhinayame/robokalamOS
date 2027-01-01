-- Company library: founders upload the company's collateral (demo decks, company and founder profiles, pitch decks, brochures,
-- videos) and employees download it after confirming a one-time code e-mailed to their own address. Every download is logged.
-- New tables and permissions only; the files table gets one more owner type so the nightly clean-up keeps these files.

INSERT INTO permissions (id, code, description) VALUES
  (UUID(), 'library:read', 'See the company library and download material after an e-mailed code'),
  (UUID(), 'library:manage', 'Add, update and retire company library material and see who downloaded it');
INSERT INTO role_permissions (role_id, permission_id)
  SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'library:read' WHERE r.code NOT IN ('learner','parent')
  ON DUPLICATE KEY UPDATE role_id = r.id;
INSERT INTO role_permissions (role_id, permission_id)
  SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'library:manage' WHERE r.code IN ('super_admin','owner','org_admin')
  ON DUPLICATE KEY UPDATE role_id = r.id;

ALTER TABLE files DROP CONSTRAINT chk_files_owner, ADD CONSTRAINT chk_files_owner CHECK (owner_type IS NULL OR owner_type IN ('material','assignment','submission','branding','portfolio','lms_lesson','lms_submission','demo_photo','highlight','class_log','hr_document','branch_audit','hr_face','data_export','library'));

CREATE TABLE library_items (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  title       VARCHAR(160) NOT NULL,
  description VARCHAR(1000) NULL,
  category    VARCHAR(40) NOT NULL,
  file_id     VARCHAR(36) NOT NULL,                     -- the current version's file
  version     INT NOT NULL DEFAULT 1,
  status      VARCHAR(10) NOT NULL DEFAULT 'active',    -- active | retired (retired: hidden from staff, kept for the log)
  downloads   INT NOT NULL DEFAULT 0,
  created_by  VARCHAR(36) NOT NULL,
  updated_by  VARCHAR(36) NOT NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_lib_org (org_id, status, category),
  CONSTRAINT fk_lib_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_lib_file FOREIGN KEY (file_id) REFERENCES files(id),
  CONSTRAINT chk_lib_status CHECK (status IN ('active','retired'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE library_versions (
  id         VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id     VARCHAR(36) NOT NULL,
  item_id    VARCHAR(36) NOT NULL,
  version    INT NOT NULL,
  file_id    VARCHAR(36) NOT NULL,
  note       VARCHAR(300) NULL,
  created_by VARCHAR(36) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_libver (item_id, version),
  CONSTRAINT fk_libver_item FOREIGN KEY (item_id) REFERENCES library_items(id),
  CONSTRAINT fk_libver_file FOREIGN KEY (file_id) REFERENCES files(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- one row per download request: the e-mailed code (hashed), then a single-use download link (hashed) once the code matches
CREATE TABLE library_codes (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  item_id       VARCHAR(36) NOT NULL,
  user_id       VARCHAR(36) NOT NULL,
  purpose       VARCHAR(20) NOT NULL,
  purpose_note  VARCHAR(200) NULL,
  code_hash     CHAR(64) NOT NULL,
  attempts      INT NOT NULL DEFAULT 0,
  expires_at    DATETIME(3) NOT NULL,
  used_at       DATETIME(3) NULL,
  dl_token_hash CHAR(64) NULL,
  dl_expires_at DATETIME(3) NULL,
  dl_used_at    DATETIME(3) NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_libcode_user (user_id, created_at),
  UNIQUE KEY uq_libcode_dl (dl_token_hash),
  CONSTRAINT fk_libcode_item FOREIGN KEY (item_id) REFERENCES library_items(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE library_downloads (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  item_id      VARCHAR(36) NOT NULL,
  version      INT NOT NULL,
  user_id      VARCHAR(36) NOT NULL,
  purpose      VARCHAR(20) NOT NULL,
  purpose_note VARCHAR(200) NULL,
  ip           VARCHAR(64) NULL,
  user_agent   VARCHAR(300) NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_libdl_org (org_id, created_at),
  KEY idx_libdl_item (item_id, created_at),
  CONSTRAINT fk_libdl_item FOREIGN KEY (item_id) REFERENCES library_items(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
