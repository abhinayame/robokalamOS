-- Phase 46: each learner's school grade lives on the learner (it used to be known only from a demo booking), and moves up once a year.
-- grade: 0 = KG, 1–12 = Grade 1–12, 13 = finished school.  grade_as_of: the day it was last set or moved up.
ALTER TABLE learners ADD COLUMN grade TINYINT NULL, ADD COLUMN grade_as_of DATE NULL, ADD COLUMN grade_source VARCHAR(10) NULL,
  ADD CONSTRAINT chk_learner_grade CHECK (grade IS NULL OR grade BETWEEN 0 AND 13),
  ADD CONSTRAINT chk_learner_grade_src CHECK (grade_source IS NULL OR grade_source IN ('staff','demo','import','promotion','family'));
ALTER TABLE learners ADD KEY idx_learners_grade (org_id, grade);
-- The month the school year starts (June in most Indian states); the yearly move-up is offered from then.
ALTER TABLE organizations ADD COLUMN school_year_month TINYINT NOT NULL DEFAULT 6, ADD CONSTRAINT chk_org_school_month CHECK (school_year_month BETWEEN 1 AND 12);

-- Fill in grades we already know, from each child's latest demo booking, counting the school years that have started since then
-- (a Grade 5 booking from August 2025 is Grade 6 from June 2026). Only learners with no grade yet; nothing else changes.
UPDATE learners l JOIN (
  SELECT b.learner_id, b.grade, b.created_at FROM demo_bookings b
   WHERE b.learner_id IS NOT NULL AND b.grade IS NOT NULL
     AND b.created_at = (SELECT MAX(z.created_at) FROM demo_bookings z WHERE z.learner_id = b.learner_id AND z.grade IS NOT NULL)
) d ON d.learner_id = l.id
SET l.grade = LEAST(13, d.grade + GREATEST(0, (YEAR(CURRENT_DATE) - (MONTH(CURRENT_DATE) < 6)) - (YEAR(d.created_at) - (MONTH(d.created_at) < 6)))),
    l.grade_as_of = CURRENT_DATE, l.grade_source = 'demo'
WHERE l.grade IS NULL;

-- One move-up per organization per school year, kept so it can be undone.
CREATE TABLE grade_promotions (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  school_year   VARCHAR(7) NOT NULL,                     -- e.g. 2027-28
  moved         INT NOT NULL DEFAULT 0,
  run_by        VARCHAR(36) NULL,
  run_at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  undone_at     DATETIME(3) NULL,
  undone_by     VARCHAR(36) NULL,
  active_key    VARCHAR(50) GENERATED ALWAYS AS (IF(undone_at IS NULL, CONCAT(org_id, ':', school_year), NULL)) STORED,
  UNIQUE KEY uq_grade_promo_active (active_key),
  KEY idx_grade_promo_org (org_id, run_at),
  CONSTRAINT fk_grade_promo_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE grade_promotion_items (
  promotion_id  VARCHAR(36) NOT NULL,
  learner_id    VARCHAR(36) NOT NULL,
  from_grade    TINYINT NOT NULL,
  to_grade      TINYINT NOT NULL,
  PRIMARY KEY (promotion_id, learner_id),
  CONSTRAINT fk_gpi_promo FOREIGN KEY (promotion_id) REFERENCES grade_promotions(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Which school grades a catalog course suits (both optional), so the right courses are suggested for each child.
ALTER TABLE courses ADD COLUMN grade_min TINYINT NULL, ADD COLUMN grade_max TINYINT NULL,
  ADD CONSTRAINT chk_course_grades CHECK ((grade_min IS NULL OR grade_min BETWEEN 0 AND 12) AND (grade_max IS NULL OR grade_max BETWEEN 0 AND 12)
    AND (grade_min IS NULL OR grade_max IS NULL OR grade_min <= grade_max));
