-- Phase 24: demo funnel — paid demo workshops (e.g. a ₹299 "Build your first robot" session), seat holds while the parent pays,
-- website enquiries, self-service manage links for parents, team alert e-mails and five new automatic-journey reminder kinds.
-- Everything is additive: free demos, existing bookings and the Phase 14 flow behave exactly as before.

ALTER TABLE organizations
  ADD COLUMN demo_alert_emails VARCHAR(500) NULL,                    -- comma-separated team inboxes told about enquiries, bookings and payments
  ADD COLUMN demo_hold_minutes SMALLINT NOT NULL DEFAULT 20,         -- how long a paid seat is held while the parent pays
  ADD CONSTRAINT chk_org_demo_hold CHECK (demo_hold_minutes BETWEEN 5 AND 240);

ALTER TABLE demo_slots
  ADD COLUMN price_paise INT NOT NULL DEFAULT 0,                     -- 0 = free demo (Phase 14 behaviour); e.g. 29900 = ₹299 paid workshop
  ADD COLUMN grade_min TINYINT NULL,                                 -- optional age band shown on the public page
  ADD COLUMN grade_max TINYINT NULL,
  ADD CONSTRAINT chk_demo_slot_price CHECK (price_paise BETWEEN 0 AND 10000000),
  ADD CONSTRAINT chk_demo_slot_grades CHECK ((grade_min IS NULL OR grade_min BETWEEN 1 AND 12) AND (grade_max IS NULL OR grade_max BETWEEN 1 AND 12) AND (grade_min IS NULL OR grade_max IS NULL OR grade_max >= grade_min));

-- A held (unpaid) seat counts against capacity, so the live-seat key now covers 'pending_payment' too.
ALTER TABLE demo_bookings DROP INDEX uq_demo_live;
ALTER TABLE demo_bookings DROP COLUMN live_key;
ALTER TABLE demo_bookings DROP CONSTRAINT chk_demo_b_status;
ALTER TABLE demo_bookings MODIFY COLUMN status VARCHAR(16) NOT NULL DEFAULT 'booked';
ALTER TABLE demo_bookings
  ADD COLUMN amount_paise      INT NOT NULL DEFAULT 0,
  ADD COLUMN payment_status    VARCHAR(10) NOT NULL DEFAULT 'none',  -- none | pending | paid | refunded
  ADD COLUMN hold_expires_at   DATETIME(3) NULL,
  ADD COLUMN provider_link_id  VARCHAR(80) NULL,                     -- Razorpay payment link for this seat
  ADD COLUMN pay_url           VARCHAR(300) NULL,
  ADD COLUMN payment_id        VARCHAR(36) NULL,                     -- payments.id once the money is recorded in Fees
  ADD COLUMN paid_at           DATETIME(3) NULL,
  ADD COLUMN status_changed_at DATETIME(3) NULL,                     -- when it became attended / no-show / cancelled / expired
  ADD COLUMN grade             TINYINT NULL,
  ADD COLUMN source            VARCHAR(80) NULL,                     -- utm_source / referral / school code
  ADD COLUMN campaign          VARCHAR(120) NULL,
  ADD COLUMN reschedule_count  TINYINT NOT NULL DEFAULT 0;
ALTER TABLE demo_bookings
  ADD COLUMN live_key VARCHAR(80) GENERATED ALWAYS AS (IF(status IN ('pending_payment','booked','attended'), CONCAT(slot_id, ':', learner_id), NULL)) STORED,
  ADD UNIQUE KEY uq_demo_live (live_key),
  ADD KEY idx_demo_link (provider_link_id),
  ADD KEY idx_demo_hold (status, hold_expires_at),
  ADD CONSTRAINT chk_demo_b_status CHECK (status IN ('pending_payment','booked','attended','no_show','cancelled','expired')),
  ADD CONSTRAINT chk_demo_b_pay CHECK (payment_status IN ('none','pending','paid','refunded'));

-- Website enquiries (a parent leaves details before choosing a slot) start the nurture journey.
ALTER TABLE crm_leads ADD COLUMN enquiry_at DATETIME(3) NULL, ADD KEY idx_leads_enquiry (org_id, enquiry_at);

-- New automatic-journey kinds (rules are created and edited in Settings → Automatic reminders, like the others).
ALTER TABLE reminder_rules DROP CONSTRAINT chk_rules_kind;
ALTER TABLE reminder_rules ADD CONSTRAINT chk_rules_kind CHECK (kind IN ('fee_due','fee_overdue','class_upcoming','absence','demo_upcoming','demo_booked','demo_followup','demo_no_show','demo_unpaid','enquiry_nurture'));
