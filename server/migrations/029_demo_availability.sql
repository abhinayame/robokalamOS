-- Phase 27: demos charged by default, and recurring availability.
--  • a school-wide default demo fee (used for every new slot; a slot can still be free)
--  • availability rules ("every Mon-Sat 10:00-19:00, 60-minute sessions"), set by admins for anyone or by a teacher for themself;
--    the system creates the bookable slots for the coming weeks and keeps them topped up
--  • a new permission demo:host for teachers (their own hours only)

ALTER TABLE organizations ADD COLUMN demo_default_price_paise INT NOT NULL DEFAULT 29900,
  ADD CONSTRAINT chk_org_demo_price CHECK (demo_default_price_paise BETWEEN 0 AND 10000000);

CREATE TABLE demo_availability (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  host_user_id  VARCHAR(36) NULL,                    -- the teacher who runs these sessions (NULL = anyone / the centre)
  title         VARCHAR(120) NOT NULL,
  days          VARCHAR(20) NOT NULL,                -- weekdays, 0 = Sunday, e.g. '1,2,3,4,5,6'
  start_time    TIME NOT NULL,                       -- local time of the school
  end_time      TIME NOT NULL,
  slot_minutes  SMALLINT NOT NULL DEFAULT 60,
  gap_minutes   SMALLINT NOT NULL DEFAULT 0,
  capacity      INT NOT NULL DEFAULT 10,
  price_paise   INT NOT NULL DEFAULT 0,
  grade_min     TINYINT NULL,
  grade_max     TINYINT NULL,
  location      VARCHAR(200) NULL,
  meeting_url   VARCHAR(500) NULL,
  branch_id     VARCHAR(36) NULL,
  course_id     VARCHAR(36) NULL,
  horizon_days  SMALLINT NOT NULL DEFAULT 14,        -- how far ahead slots are opened
  valid_from    DATE NULL,
  valid_until   DATE NULL,
  skip_dates    JSON NULL,                           -- holidays: ["2026-12-25", ...]
  active        BOOLEAN NOT NULL DEFAULT TRUE,
  created_by    VARCHAR(36) NOT NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_avail_org (org_id, active),
  KEY idx_avail_host (host_user_id),
  CONSTRAINT fk_avail_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_avail_creator FOREIGN KEY (created_by) REFERENCES users(id),
  CONSTRAINT chk_avail_times CHECK (end_time > start_time),
  CONSTRAINT chk_avail_len CHECK (slot_minutes BETWEEN 15 AND 480 AND gap_minutes BETWEEN 0 AND 240),
  CONSTRAINT chk_avail_cap CHECK (capacity BETWEEN 1 AND 500),
  CONSTRAINT chk_avail_price CHECK (price_paise BETWEEN 0 AND 10000000),
  CONSTRAINT chk_avail_horizon CHECK (horizon_days BETWEEN 1 AND 60)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE demo_slots
  ADD COLUMN availability_id VARCHAR(36) NULL,
  ADD UNIQUE KEY uq_demo_slot_rule_time (availability_id, starts_at),
  ADD KEY idx_demo_slot_host_time (host_user_id, starts_at);

INSERT INTO permissions (id, code, description) VALUES (UUID(), 'demo:host', 'Set your own demo-class hours and see your demo sessions');
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code = 'demo:host' WHERE r.code IN ('super_admin','org_admin','branch_admin','teacher');
