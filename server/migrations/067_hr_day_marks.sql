-- HR sets a day's attendance status by hand on the monthly attendance calendar.
-- A mark wins over what check-ins, leave and holidays would show for that day; removing it goes back to automatic.
CREATE TABLE hr_day_marks (
  org_id     VARCHAR(36) NOT NULL,
  user_id    VARCHAR(36) NOT NULL,
  work_date  DATE        NOT NULL,
  mark       VARCHAR(20) NOT NULL,
  note       VARCHAR(300) NULL,
  marked_by  VARCHAR(36) NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (org_id, user_id, work_date),
  KEY idx_hr_day_marks_month (org_id, work_date),
  CONSTRAINT chk_hr_day_mark CHECK (mark IN ('present','absent','half_day','early_leave','permission','on_duty','wfh','paid_holiday','week_off','paid_leave','unpaid_leave'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
