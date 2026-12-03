-- Phase 32: team inbox, smarter bots, bot analytics, Instagram / Facebook messages. Additive.
-- Instagram and Facebook senders are stored as "ig:<id>" / "fb:<id>" in the phone column, so it is widened.
ALTER TABLE wa_contacts MODIFY phone VARCHAR(40) NOT NULL;
ALTER TABLE wa_conversation MODIFY phone VARCHAR(40) NOT NULL;
ALTER TABLE wa_flow_sessions MODIFY phone VARCHAR(40) NOT NULL;
ALTER TABLE wa_contacts
  ADD COLUMN channel     VARCHAR(10) NOT NULL DEFAULT 'whatsapp',   -- whatsapp | instagram | facebook
  ADD COLUMN assigned_to VARCHAR(36) NULL,                          -- the team member who owns the chat
  ADD COLUMN labels      VARCHAR(500) NULL,                         -- JSON array, e.g. ["Hot lead","Fee query"]
  ADD KEY idx_contacts_assigned (org_id, assigned_to);
ALTER TABLE wa_flow_sessions ADD COLUMN resume_at DATETIME(3) NULL, ADD COLUMN enter_step BOOLEAN NOT NULL DEFAULT FALSE, ADD KEY idx_flow_resume (resume_at);

ALTER TABLE organizations
  ADD COLUMN office_days  VARCHAR(20) NOT NULL DEFAULT '1,2,3,4,5,6',   -- ISO weekdays the team answers (1 = Monday)
  ADD COLUMN office_open  CHAR(5) NOT NULL DEFAULT '09:00',
  ADD COLUMN office_close CHAR(5) NOT NULL DEFAULT '19:00',
  ADD COLUMN inbox_auto_assign BOOLEAN NOT NULL DEFAULT FALSE;           -- share new chats out in turn among the team

CREATE TABLE wa_notes (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  phone       VARCHAR(40) NOT NULL,
  user_id     VARCHAR(36) NOT NULL,
  body        VARCHAR(1000) NOT NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_notes_phone (org_id, phone, created_at)
);
CREATE TABLE wa_quick_replies (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  shortcut    VARCHAR(30) NOT NULL,                                  -- typed as /fees
  body        VARCHAR(2000) NOT NULL,
  created_by  VARCHAR(36) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_quick_reply (org_id, shortcut)
);
-- Bot analytics: which bots start, which steps people reach, what they finish, and messages nothing understood.
CREATE TABLE wa_flow_events (
  id          BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  flow_id     VARCHAR(36) NULL,
  step_id     VARCHAR(40) NULL,
  phone       VARCHAR(40) NOT NULL,
  kind        VARCHAR(10) NOT NULL,                                  -- start | step | finish | action | unmatched
  detail      VARCHAR(300) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_flow_events (org_id, flow_id, created_at),
  KEY idx_flow_unmatched (org_id, kind, created_at)
);
