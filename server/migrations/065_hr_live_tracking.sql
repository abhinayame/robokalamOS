-- Phase 58: live tracking of field staff in HRMS SJ.
-- Location is recorded only while an employee is checked in at work (not working from home), only for employees HR has switched
-- tracking on for, and only after the employee has agreed in the app. The Android staff app sends location in the background with a
-- per-device key that can do nothing except send that employee's location; the website sends it while the page is open.
-- Distance, stops and the route are worked out from the stored points. Old points are deleted after the number of days set by HR.
-- No existing record is changed.

ALTER TABLE hr_settings
  ADD COLUMN track_ping_seconds        INT          NOT NULL DEFAULT 60,     -- how often the app records a point
  ADD COLUMN track_offline_alert_min   INT          NOT NULL DEFAULT 15,     -- tell HR when a checked-in person sends nothing for this long
  ADD COLUMN track_keep_days           INT          NOT NULL DEFAULT 90,     -- points older than this are deleted
  ADD COLUMN track_km_rate_paise       BIGINT       NULL,                    -- travel allowance per km (NULL = not used)
  ADD COLUMN selfie_check_in           BOOLEAN      NOT NULL DEFAULT FALSE,  -- ask for a photo at office / field check-in
  ADD CONSTRAINT chk_hrset_ping CHECK (track_ping_seconds BETWEEN 15 AND 900),
  ADD CONSTRAINT chk_hrset_off CHECK (track_offline_alert_min BETWEEN 5 AND 240),
  ADD CONSTRAINT chk_hrset_keep CHECK (track_keep_days BETWEEN 7 AND 400);

ALTER TABLE hr_employees
  ADD COLUMN track_on          BOOLEAN     NOT NULL DEFAULT FALSE,   -- HR switched live tracking on for this person
  ADD COLUMN track_consent_at  DATETIME(3) NULL,                     -- the employee agreed (NULL = not agreed or withdrawn)
  ADD COLUMN track_alerted_at  DATETIME(3) NULL;                     -- last "no signal" alert, so HR is not told again and again

ALTER TABLE hr_attendance
  ADD COLUMN selfie_file_id VARCHAR(36) NULL;

ALTER TABLE hr_claims
  ADD COLUMN track_month VARCHAR(7) NULL,                            -- travel allowance made from GPS distance for this month
  ADD UNIQUE KEY uq_hrclaim_track (org_id, user_id, track_month);

-- the staff app's key for one phone (only the hash is kept)
CREATE TABLE hr_track_devices (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  user_id      VARCHAR(36) NOT NULL,
  name         VARCHAR(80) NOT NULL,
  key_hash     CHAR(64) NOT NULL,
  key_hint     VARCHAR(10) NOT NULL,
  app_version  VARCHAR(20) NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_seen_at DATETIME(3) NULL,
  revoked_at   DATETIME(3) NULL,
  UNIQUE KEY uq_hrtd_key (key_hash),
  KEY idx_hrtd_user (org_id, user_id),
  CONSTRAINT fk_hrtd_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrtd_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- one recorded position
CREATE TABLE hr_track_points (
  id            BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  user_id       VARCHAR(36) NOT NULL,
  attendance_id VARCHAR(36) NULL,
  at            DATETIME(3) NOT NULL,                 -- when the phone took it (UTC)
  lat           DECIMAL(9,6) NOT NULL,
  lng           DECIMAL(9,6) NOT NULL,
  accuracy_m    INT NULL,
  speed_kmh     DECIMAL(6,1) NULL,
  battery       TINYINT NULL,
  charging      BOOLEAN NULL,
  mock          BOOLEAN NOT NULL DEFAULT FALSE,       -- the phone said the location came from a fake-location app
  source        VARCHAR(4) NOT NULL DEFAULT 'app',
  received_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_hrtp (user_id, at),                   -- the app resends points it could not send; repeats are ignored
  KEY idx_hrtp (org_id, user_id, at),
  KEY idx_hrtp_age (at),
  CONSTRAINT fk_hrtp_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrtp_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_hrtp_src CHECK (source IN ('app','web'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- things that happened on the phone or that the server noticed
CREATE TABLE hr_track_events (
  id         VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id     VARCHAR(36) NOT NULL,
  user_id    VARCHAR(36) NOT NULL,
  at         DATETIME(3) NOT NULL,
  kind       VARCHAR(16) NOT NULL,
  detail     VARCHAR(200) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrte (org_id, user_id, at),
  CONSTRAINT fk_hrte_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrte_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT chk_hrte_kind CHECK (kind IN ('gps_off','gps_on','permission_off','permission_on','mock','no_signal','signal_back','battery_low','tracking_start','tracking_stop','app_stopped','consent_on','consent_off','jump'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- client / school visits and meetings logged by field staff
CREATE TABLE hr_visits (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  user_id       VARCHAR(36) NOT NULL,
  attendance_id VARCHAR(36) NULL,
  client_name   VARCHAR(160) NOT NULL,
  purpose       VARCHAR(40) NOT NULL DEFAULT 'meeting',
  notes         VARCHAR(2000) NULL,
  outcome       VARCHAR(500) NULL,
  started_at    DATETIME(3) NOT NULL,
  ended_at      DATETIME(3) NULL,
  lat           DECIMAL(9,6) NULL,
  lng           DECIMAL(9,6) NULL,
  accuracy_m    INT NULL,
  end_lat       DECIMAL(9,6) NULL,
  end_lng       DECIMAL(9,6) NULL,
  photo_file_id VARCHAR(36) NULL,
  location_id   VARCHAR(36) NULL,                    -- a saved work location it was at, if any
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_hrvisit (org_id, user_id, started_at),
  KEY idx_hrvisit_day (org_id, started_at),
  CONSTRAINT fk_hrvisit_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_hrvisit_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
