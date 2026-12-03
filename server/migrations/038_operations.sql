-- Phase 36: operations. Inventory (kits and parts per branch), payroll runs with payslips, school programme agreements and invoices,
-- and the ledger names used for the Tally / Zoho Books exports.

INSERT INTO permissions (id, code, description) VALUES
  (UUID(), 'inventory:read', 'See kits and parts in stock'),
  (UUID(), 'inventory:manage', 'Receive, issue, move and adjust kits and parts'),
  (UUID(), 'ops:read', 'See the branch dashboard and export accounts to Tally / Zoho Books'),
  (UUID(), 'partner:manage', 'Manage school programme agreements and their invoices');
INSERT INTO role_permissions (role_id, permission_id)
SELECT r.id, p.id FROM roles r JOIN permissions p ON (p.code = 'inventory:read' AND r.code IN ('super_admin','org_admin','branch_admin','teacher','accountant'))
  OR (p.code = 'inventory:manage' AND r.code IN ('super_admin','org_admin','branch_admin'))
  OR (p.code = 'ops:read' AND r.code IN ('super_admin','org_admin','branch_admin','accountant'))
  OR (p.code = 'partner:manage' AND r.code IN ('super_admin','org_admin','accountant'));

CREATE TABLE inventory_items (
  id              VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id          VARCHAR(36) NOT NULL,
  name            VARCHAR(120) NOT NULL,
  sku             VARCHAR(40) NOT NULL,
  category        VARCHAR(12) NOT NULL DEFAULT 'kit',     -- kit | component | tool | merch
  unit            VARCHAR(16) NOT NULL DEFAULT 'pcs',
  cost_paise      BIGINT NOT NULL DEFAULT 0,
  price_paise     BIGINT NOT NULL DEFAULT 0,
  reorder_level   INT NOT NULL DEFAULT 0,
  active          BOOLEAN NOT NULL DEFAULT TRUE,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_inventory_sku (org_id, sku),
  CONSTRAINT chk_inventory_cat CHECK (category IN ('kit','component','tool','merch'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Stock per item per place; branch_id '' is the main store.
CREATE TABLE inventory_stock (
  item_id    VARCHAR(36) NOT NULL,
  branch_id  VARCHAR(36) NOT NULL DEFAULT '',
  qty        INT NOT NULL DEFAULT 0,
  PRIMARY KEY (item_id, branch_id),
  CONSTRAINT chk_inventory_qty CHECK (qty >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE inventory_moves (
  id               VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id           VARCHAR(36) NOT NULL,
  item_id          VARCHAR(36) NOT NULL,
  branch_id        VARCHAR(36) NOT NULL DEFAULT '',
  kind             VARCHAR(14) NOT NULL,                  -- receive | issue | return | adjust | transfer_out | transfer_in
  qty_change       INT NOT NULL,
  learner_id       VARCHAR(36) NULL,
  batch_id         VARCHAR(36) NULL,
  unit_cost_paise  BIGINT NULL,
  note             VARCHAR(300) NULL,
  created_by       VARCHAR(36) NULL,
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_moves_item (item_id, created_at),
  KEY idx_moves_org (org_id, created_at),
  KEY idx_moves_learner (learner_id),
  CONSTRAINT chk_moves_kind CHECK (kind IN ('receive','issue','return','adjust','transfer_out','transfer_in'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A month's payroll, locked once approved; one line per trainer with adjustments (bonus, deduction, travel...).
CREATE TABLE payroll_runs (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  month         CHAR(7) NOT NULL,
  status        VARCHAR(10) NOT NULL DEFAULT 'draft',    -- draft | approved | paid
  total_paise   BIGINT NOT NULL DEFAULT 0,
  created_by    VARCHAR(36) NULL,
  approved_by   VARCHAR(36) NULL,
  approved_at   DATETIME(3) NULL,
  paid_at       DATETIME(3) NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_payroll_month (org_id, month),
  CONSTRAINT chk_payroll_status CHECK (status IN ('draft','approved','paid'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE payroll_lines (
  id               VARCHAR(36) NOT NULL PRIMARY KEY,
  run_id           VARCHAR(36) NOT NULL,
  teacher_user_id  VARCHAR(36) NOT NULL,
  classes          INT NOT NULL DEFAULT 0,
  minutes          INT NOT NULL DEFAULT 0,
  rate_paise       BIGINT NULL,
  base_paise       BIGINT NOT NULL DEFAULT 0,
  adjustments      JSON NULL,                             -- [{label, amount_paise}]
  total_paise      BIGINT NOT NULL DEFAULT 0,
  paid_reference   VARCHAR(100) NULL,
  UNIQUE KEY uq_payroll_line (run_id, teacher_user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- School programmes: the school pays per student per period for classes run inside the school.
CREATE TABLE partner_agreements (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  partner_id    VARCHAR(36) NOT NULL,
  title         VARCHAR(120) NOT NULL,
  start_date    DATE NOT NULL,
  end_date      DATE NOT NULL,
  students      INT NOT NULL DEFAULT 0,
  rate_paise    BIGINT NOT NULL DEFAULT 0,                 -- per student per billing period
  billing       VARCHAR(8) NOT NULL DEFAULT 'term',        -- monthly | term | annual
  status        VARCHAR(8) NOT NULL DEFAULT 'active',      -- active | ended
  notes         VARCHAR(500) NULL,
  created_by    VARCHAR(36) NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_agreements_org (org_id, end_date),
  CONSTRAINT chk_agreement_billing CHECK (billing IN ('monthly','term','annual')),
  CONSTRAINT chk_agreement_status CHECK (status IN ('active','ended')),
  CONSTRAINT chk_agreement_dates CHECK (end_date >= start_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE partner_invoices (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  agreement_id  VARCHAR(36) NOT NULL,
  invoice_no    VARCHAR(30) NOT NULL,
  period_label  VARCHAR(60) NOT NULL,
  students      INT NOT NULL DEFAULT 0,
  amount_paise  BIGINT NOT NULL,
  issued_on     DATE NOT NULL,
  due_date      DATE NOT NULL,
  status        VARCHAR(8) NOT NULL DEFAULT 'unpaid',      -- unpaid | paid | void
  paid_on       DATE NULL,
  reference     VARCHAR(100) NULL,
  created_by    VARCHAR(36) NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_partner_invoice_no (org_id, invoice_no),
  KEY idx_partner_invoices (agreement_id),
  CONSTRAINT chk_pinv_status CHECK (status IN ('unpaid','paid','void')),
  CONSTRAINT chk_pinv_amount CHECK (amount_paise > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
ALTER TABLE batches ADD COLUMN partner_agreement_id VARCHAR(36) NULL;

-- Ledger names for the Tally / Zoho Books exports.
ALTER TABLE organizations
  ADD COLUMN acct_income_ledger   VARCHAR(80) NOT NULL DEFAULT 'Course Fees',
  ADD COLUMN acct_cash_ledger     VARCHAR(80) NOT NULL DEFAULT 'Cash',
  ADD COLUMN acct_bank_ledger     VARCHAR(80) NOT NULL DEFAULT 'Bank Account',
  ADD COLUMN acct_salary_ledger   VARCHAR(80) NOT NULL DEFAULT 'Trainer Salaries',
  ADD COLUMN acct_partner_ledger  VARCHAR(80) NOT NULL DEFAULT 'School Programme Income';
