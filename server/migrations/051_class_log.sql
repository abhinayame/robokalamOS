-- Phase 46: the class log. Each catalog course can carry its syllabus (an ordered list of topics), and after each class the trainer
-- ticks the topics covered, writes a short note for families (and one for the team) and can add a photo. Absent children's families
-- get a "what you missed" message once; a cover trainer sees where the batch got to; batches falling behind the plan are flagged.

CREATE TABLE course_topics (
  id              VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id          VARCHAR(36) NOT NULL,
  course_id       VARCHAR(36) NOT NULL,
  position        SMALLINT NOT NULL,
  title           VARCHAR(200) NOT NULL,
  objectives      VARCHAR(1000) NULL,
  planned_session SMALLINT NOT NULL,                 -- the class number by which this topic should be done (1 = first class)
  deleted_at      DATETIME(3) NULL,                  -- removed from the syllabus; kept because old logs point to it
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_course_topics (course_id, deleted_at, position),
  CONSTRAINT fk_ct_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_ct_course FOREIGN KEY (course_id) REFERENCES courses(id),
  CONSTRAINT chk_ct_planned CHECK (planned_session >= 1 AND position >= 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE class_logs (
  session_id      VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id          VARCHAR(36) NOT NULL,
  batch_id        VARCHAR(36) NOT NULL,
  summary         VARCHAR(1000) NULL,                -- for families: what the class did
  staff_note      VARCHAR(1000) NULL,                -- for the team only (e.g. for a cover trainer)
  photo_file_id   VARCHAR(36) NULL,
  logged_by       VARCHAR(36) NOT NULL,
  logged_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_class_logs_batch (batch_id, logged_at),
  CONSTRAINT fk_clog_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_clog_session FOREIGN KEY (session_id) REFERENCES class_sessions(id),
  CONSTRAINT fk_clog_user FOREIGN KEY (logged_by) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE class_log_topics (
  session_id      VARCHAR(36) NOT NULL,
  topic_id        VARCHAR(36) NOT NULL,
  batch_id        VARCHAR(36) NOT NULL,
  PRIMARY KEY (session_id, topic_id),
  KEY idx_clt_batch (batch_id, topic_id),
  CONSTRAINT fk_clt_log FOREIGN KEY (session_id) REFERENCES class_logs(session_id),
  CONSTRAINT fk_clt_topic FOREIGN KEY (topic_id) REFERENCES course_topics(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One "what you missed" message per absent child per class, so sending twice never repeats it.
CREATE TABLE class_missed_notes (
  session_id      VARCHAR(36) NOT NULL,
  learner_id      VARCHAR(36) NOT NULL,
  org_id          VARCHAR(36) NOT NULL,
  channel         VARCHAR(10) NOT NULL,              -- whatsapp | email | none
  sent_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (session_id, learner_id),
  CONSTRAINT chk_cmn_channel CHECK (channel IN ('whatsapp','email','none'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The team is told at most once a week that a batch is behind its syllabus.
CREATE TABLE syllabus_alerts (
  batch_id        VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id          VARCHAR(36) NOT NULL,
  behind_by       SMALLINT NOT NULL,
  alerted_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE files DROP CONSTRAINT chk_files_owner, ADD CONSTRAINT chk_files_owner CHECK (owner_type IS NULL OR owner_type IN ('material','assignment','submission','branding','portfolio','lms_lesson','lms_submission','demo_photo','highlight','class_log'));
