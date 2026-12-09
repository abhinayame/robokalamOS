-- Phase 46: reminder e-mails when Razorpay cannot collect a plan payment ("dunning"). Each step is sent once per episode
-- (from the day Razorpay first reports the payment as pending until the subscription is active again).
ALTER TABLE org_subscriptions ADD COLUMN dunning_started_at DATETIME(3) NULL, ADD COLUMN halted_at DATETIME(3) NULL;
CREATE TABLE saas_dunning (
  org_id      VARCHAR(36) NOT NULL,
  episode     DATETIME(3) NOT NULL,                    -- the dunning_started_at this step belongs to
  step        VARCHAR(12) NOT NULL,                    -- failed | reminder | halted | final | recovered
  recipients  SMALLINT NOT NULL DEFAULT 0,
  sent_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (org_id, episode, step),
  CONSTRAINT fk_dunning_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_dunning_step CHECK (step IN ('failed','reminder','halted','final','recovered'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
