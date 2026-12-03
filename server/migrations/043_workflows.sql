-- Phase 41 (Engage workflows + bot builder v2).
-- Bots: edits go to a draft that is published when ready (the live bot keeps running meanwhile).
-- Workflows: event-driven automations per contact (an event starts a run; runs wait, branch, wait for another event, call APIs, retry, and
-- end up in a dead-letter list when they cannot go on). Every run keeps a step-by-step log.

ALTER TABLE wa_flows
  ADD COLUMN draft_definition MEDIUMTEXT NULL,
  ADD COLUMN draft_updated_at DATETIME(3) NULL,
  ADD COLUMN draft_by VARCHAR(36) NULL,
  ADD COLUMN published_at DATETIME(3) NULL,
  ADD COLUMN published_by VARCHAR(36) NULL;

-- Values API steps can use ({{secret.NAME}} in a header) without anyone seeing them again. Encrypted like WhatsApp tokens.
CREATE TABLE wf_secrets (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  name        VARCHAR(40) NOT NULL,
  value_enc   TEXT NOT NULL,
  created_by  VARCHAR(36) NULL,
  updated_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_wf_secret (org_id, name),
  CONSTRAINT fk_wf_secret_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE wa_workflows (
  id               VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id           VARCHAR(36) NOT NULL,
  name             VARCHAR(120) NOT NULL,
  description      VARCHAR(300) NULL,
  status           VARCHAR(10) NOT NULL DEFAULT 'draft',       -- draft | active | paused
  trigger_event    VARCHAR(40) NOT NULL,
  trigger_match    JSON NULL,                                  -- e.g. {"label": "vip"} or {"keyword": "fees"}
  definition       MEDIUMTEXT NOT NULL,                        -- published: {nodes: [...]}
  draft_definition MEDIUMTEXT NULL,
  version          INT NOT NULL DEFAULT 0,
  reentry          VARCHAR(12) NOT NULL DEFAULT 'once',        -- once | always | after_days
  reentry_days     INT NULL,
  created_by       VARCHAR(36) NULL,
  published_at     DATETIME(3) NULL,
  published_by     VARCHAR(36) NULL,
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_wf_trigger (org_id, status, trigger_event),
  CONSTRAINT fk_wf_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_wf_status CHECK (status IN ('draft','active','paused')),
  CONSTRAINT chk_wf_reentry CHECK (reentry IN ('once','always','after_days'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The event bus: everything that can start or wake a workflow, in order. Kept 30 days.
CREATE TABLE wf_events (
  id            BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  type          VARCHAR(40) NOT NULL,
  phone         VARCHAR(40) NULL,
  data          JSON NULL,
  processed_at  DATETIME(3) NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_wfe_queue (processed_at, id),
  KEY idx_wfe_org (org_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE wf_runs (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  workflow_id  VARCHAR(36) NOT NULL,
  version      INT NOT NULL,
  phone        VARCHAR(40) NOT NULL,
  status       VARCHAR(10) NOT NULL DEFAULT 'running',      -- running | waiting | completed | failed | dead | cancelled
  step_id      VARCHAR(40) NULL,
  vars         JSON NULL,
  wake_at      DATETIME(3) NULL,
  wait_event   VARCHAR(40) NULL,
  attempts     INT NOT NULL DEFAULT 0,
  last_error   VARCHAR(500) NULL,
  event_id     BIGINT NULL,
  claim_token  VARCHAR(36) NULL,
  claimed_at   DATETIME(3) NULL,
  started_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  finished_at  DATETIME(3) NULL,
  updated_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_wfr_due (status, wake_at),
  KEY idx_wfr_wf (workflow_id, phone, started_at),
  KEY idx_wfr_wait (org_id, wait_event, phone, status),
  CONSTRAINT fk_wfr_wf FOREIGN KEY (workflow_id) REFERENCES wa_workflows(id) ON DELETE CASCADE,
  CONSTRAINT chk_wfr_status CHECK (status IN ('running','waiting','completed','failed','dead','cancelled'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE wf_run_logs (
  id        BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  run_id    VARCHAR(36) NOT NULL,
  step_id   VARCHAR(40) NULL,
  kind      VARCHAR(10) NOT NULL,                             -- start | step | ok | branch | wait | woke | retry | error | dead | done | note
  detail    VARCHAR(500) NULL,
  at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_wfl_run (run_id, id),
  CONSTRAINT fk_wfl_run FOREIGN KEY (run_id) REFERENCES wf_runs(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
