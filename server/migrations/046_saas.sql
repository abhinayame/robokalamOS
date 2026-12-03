-- Phase 44 (SaaS + production): plans with limits, usage metering, Robokalam's own subscription billing through Razorpay Subscriptions
-- (separate from the organization's WhatsApp charges, which Meta bills directly), GST invoices, new team roles, and operations alerts.
-- Additive only: existing roles keep every permission they had; organizations without a subscription row keep working with no limits.

-- ------------------------------------------------------------------ permissions and roles
INSERT INTO permissions (id, code, description) VALUES
  (UUID(), 'billing:read', 'See the plan, usage and invoices'),
  (UUID(), 'billing:manage', 'Change the plan, pay and cancel the subscription'),
  (UUID(), 'engage:marketing', 'Run marketing on WhatsApp: templates, workflows, click-to-chat links, report schedules'),
  (UUID(), 'engage:sales', 'Manage the shop: catalog, orders, payments and online stores'),
  (UUID(), 'engage:support', 'Manage AI agents and their knowledge'),
  (UUID(), 'engage:developer', 'Manage API keys and webhooks');

INSERT INTO roles (id, code, name, description) VALUES
  (UUID(), 'owner',             'Owner',             'Owns the organization: everything an admin can do, plus billing and naming other owners'),
  (UUID(), 'marketing_manager', 'Marketing manager', 'Campaigns, templates, workflows, contacts and links'),
  (UUID(), 'sales_manager',     'Sales manager',     'Shop, orders and contacts'),
  (UUID(), 'support_manager',   'Support manager',   'Team inbox, AI agents and contacts'),
  (UUID(), 'agent',             'Agent',             'Answers chats in the team inbox'),
  (UUID(), 'analyst',           'Analyst',           'Read-only: reports, dashboards and WhatsApp results'),
  (UUID(), 'developer',         'Developer',         'API keys and webhooks');

-- organization admins can see and manage billing (they already control the whole organization)
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON p.code IN ('billing:read','billing:manage') WHERE r.code IN ('org_admin');
-- the owner holds everything an organization admin holds (billing included, granted just above)
INSERT INTO role_permissions (role_id, permission_id)
SELECT o.id, rp.permission_id FROM roles o JOIN roles a ON a.code = 'org_admin' JOIN role_permissions rp ON rp.role_id = a.id WHERE o.code = 'owner';
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON
     (r.code = 'marketing_manager' AND p.code IN ('dashboard:view','engage:read','engage:marketing','comms:read','comms:campaign','crm:read','crm:manage','tag:read','tag:apply'))
  OR (r.code = 'sales_manager'     AND p.code IN ('dashboard:view','engage:read','engage:sales','crm:read','crm:manage','tag:read','tag:apply'))
  OR (r.code = 'support_manager'   AND p.code IN ('dashboard:view','engage:read','engage:support','crm:read','crm:manage','tag:read','tag:apply'))
  OR (r.code = 'agent'             AND p.code IN ('dashboard:view','crm:read','crm:manage','tag:read','tag:apply'))
  OR (r.code = 'analyst'           AND p.code IN ('dashboard:view','engage:read','crm:read','comms:read','report:read','billing:read'))
  OR (r.code = 'developer'         AND p.code IN ('dashboard:view','engage:read','engage:developer'));

-- ------------------------------------------------------------------ plans
-- limits: NULL = no limit. Prices and Razorpay plan ids are entered by the platform owner (Platform → Plans & billing); nothing is charged
-- until a plan has a Razorpay plan id. The limits below are starting values the platform owner can change.
CREATE TABLE saas_plans (
  code             VARCHAR(20) NOT NULL PRIMARY KEY,
  name             VARCHAR(60) NOT NULL,
  description      VARCHAR(300) NULL,
  sort             INT NOT NULL DEFAULT 0,
  price_monthly    DECIMAL(12,2) NULL,             -- before GST
  price_yearly     DECIMAL(12,2) NULL,             -- before GST
  rzp_plan_monthly VARCHAR(40) NULL,               -- Razorpay plan id (its amount must be the price with GST)
  rzp_plan_yearly  VARCHAR(40) NULL,
  max_staff_users  INT NULL,
  max_wa_numbers   INT NULL,
  max_contacts     INT NULL,
  max_campaign_messages INT NULL,                  -- per calendar month
  max_ai_answers   INT NULL,                       -- per calendar month
  max_workflows    INT NULL,                       -- active at once
  max_api_keys     INT NULL,
  public           BOOLEAN NOT NULL DEFAULT TRUE,  -- offered on the billing page
  active           BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
INSERT INTO saas_plans (code, name, description, sort, max_staff_users, max_wa_numbers, max_contacts, max_campaign_messages, max_ai_answers, max_workflows, max_api_keys, public) VALUES
  ('trial',        'Trial',        'Try everything for a limited time.', 0, 3, 1, 500, 1000, 200, 3, 1, FALSE),
  ('starter',      'Starter',      'One number and a small team.', 1, 5, 1, 2000, 10000, 1000, 5, 2, TRUE),
  ('growth',       'Growth',       'More people, numbers and campaigns.', 2, 15, 2, 10000, 50000, 5000, 20, 5, TRUE),
  ('professional', 'Professional', 'For busy teams with several numbers.', 3, 40, 5, 50000, 250000, 25000, 100, 20, TRUE),
  ('enterprise',   'Enterprise',   'No set limits; agreed with Robokalam.', 4, NULL, NULL, NULL, NULL, NULL, NULL, NULL, TRUE);

CREATE TABLE saas_settings (
  id               TINYINT NOT NULL PRIMARY KEY,
  trial_days       INT NOT NULL DEFAULT 14,
  trial_on_create  BOOLEAN NOT NULL DEFAULT TRUE,  -- new organizations start on the trial plan
  gst_percent      DECIMAL(5,2) NOT NULL DEFAULT 18.00,
  seller_name      VARCHAR(160) NULL,
  seller_gstin     VARCHAR(15) NULL,
  seller_address   VARCHAR(400) NULL,
  sac_code         VARCHAR(10) NULL,
  invoice_prefix   VARCHAR(10) NOT NULL DEFAULT 'RKS',
  next_invoice_no  INT NOT NULL DEFAULT 1,
  alert_emails     VARCHAR(500) NULL,               -- operations alerts go here
  updated_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
INSERT INTO saas_settings (id) VALUES (1);

-- One row per organization that is on a plan. No row = an organization from before plans existed: no limits.
CREATE TABLE org_subscriptions (
  org_id               VARCHAR(36) NOT NULL PRIMARY KEY,
  plan_code            VARCHAR(20) NOT NULL,
  status               VARCHAR(12) NOT NULL,                -- trialing | active | past_due | halted | cancelled | expired
  billing_cycle        VARCHAR(8) NULL,                     -- monthly | yearly
  trial_ends_at        DATETIME(3) NULL,
  current_start        DATETIME(3) NULL,
  current_end          DATETIME(3) NULL,
  rzp_subscription_id  VARCHAR(40) NULL,
  rzp_status           VARCHAR(20) NULL,
  checkout_url         VARCHAR(300) NULL,
  pending_plan         VARCHAR(20) NULL,                    -- chosen, waiting for Razorpay to confirm
  pending_cycle        VARCHAR(8) NULL,
  cancel_at_period_end BOOLEAN NOT NULL DEFAULT FALSE,
  manual               BOOLEAN NOT NULL DEFAULT FALSE,      -- set by the platform owner (e.g. an Enterprise agreement)
  billing_name         VARCHAR(160) NULL,
  billing_email        VARCHAR(190) NULL,
  billing_gstin        VARCHAR(15) NULL,
  billing_address      VARCHAR(400) NULL,
  notes                VARCHAR(500) NULL,
  created_at           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_osub_rzp (rzp_subscription_id),
  CONSTRAINT fk_osub_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_osub_plan FOREIGN KEY (plan_code) REFERENCES saas_plans(code),
  CONSTRAINT chk_osub_status CHECK (status IN ('trialing','active','past_due','halted','cancelled','expired'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE saas_invoices (
  id              VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id          VARCHAR(36) NOT NULL,
  number          VARCHAR(30) NOT NULL,
  plan_code       VARCHAR(20) NOT NULL,
  billing_cycle   VARCHAR(8) NULL,
  period_start    DATETIME(3) NULL,
  period_end      DATETIME(3) NULL,
  amount          DECIMAL(12,2) NOT NULL,          -- before GST
  tax_percent     DECIMAL(5,2) NOT NULL,
  tax             DECIMAL(12,2) NOT NULL,
  total           DECIMAL(12,2) NOT NULL,          -- what Razorpay collected
  currency        VARCHAR(3) NOT NULL DEFAULT 'INR',
  status          VARCHAR(8) NOT NULL DEFAULT 'paid',
  rzp_payment_id  VARCHAR(40) NULL,
  rzp_invoice_id  VARCHAR(40) NULL,
  paid_at         DATETIME(3) NULL,
  buyer           TEXT NULL,                        -- snapshot (JSON) at the time of the invoice
  seller          TEXT NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_sinv_number (number),
  UNIQUE KEY uq_sinv_payment (rzp_payment_id),
  KEY idx_sinv_org (org_id, created_at),
  CONSTRAINT fk_sinv_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_sinv_status CHECK (status IN ('paid','void'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE saas_events (
  id       BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  org_id   VARCHAR(36) NOT NULL,
  kind     VARCHAR(30) NOT NULL,
  detail   VARCHAR(500) NULL,
  at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_se_org (org_id, at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Usage per organization per calendar month, recorded by the hourly worker from the real records (history for the usage chart).
CREATE TABLE usage_snapshots (
  org_id      VARCHAR(36) NOT NULL,
  period      CHAR(7) NOT NULL,                     -- YYYY-MM
  metric      VARCHAR(30) NOT NULL,
  value       INT NOT NULL,
  updated_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (org_id, period, metric)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ------------------------------------------------------------------ operations alerts
CREATE TABLE ops_alerts (
  id           BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  rule         VARCHAR(40) NOT NULL,
  status       VARCHAR(10) NOT NULL DEFAULT 'firing',  -- firing | resolved
  detail       VARCHAR(500) NULL,
  value        DECIMAL(14,2) NULL,
  fired_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  resolved_at  DATETIME(3) NULL,
  KEY idx_alert_rule (rule, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE worker_heartbeats (
  name     VARCHAR(40) NOT NULL PRIMARY KEY,
  beat_at  DATETIME(3) NOT NULL,
  info     VARCHAR(200) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
