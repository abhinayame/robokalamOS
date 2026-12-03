-- Phase 39 (Engage): contact profiles with custom fields, lists, import / export, duplicates linked as one person;
-- inbox conversation status, priority, teams, a "someone is replying" lock, live updates, and agent availability.
-- Additive: wa_contacts stays the one contact record (labels stay the tags), nothing is copied or deleted.

ALTER TABLE wa_contacts
  ADD COLUMN email        VARCHAR(160) NULL,
  ADD COLUMN city         VARCHAR(80) NULL,
  ADD COLUMN custom       JSON NULL,                                  -- {field_key: value} for the organization's custom fields
  ADD COLUMN source       VARCHAR(20) NULL,                           -- whatsapp | instagram | facebook | import | manual
  ADD COLUMN merged_into  VARCHAR(40) NULL,                           -- the main record when two records are the same person
  ADD COLUMN conv_status  VARCHAR(10) NOT NULL DEFAULT 'open',        -- open | pending | resolved
  ADD COLUMN priority     VARCHAR(8) NOT NULL DEFAULT 'normal',       -- low | normal | high | urgent
  ADD COLUMN team_id      VARCHAR(36) NULL,
  ADD COLUMN resolved_at  DATETIME(3) NULL,
  ADD COLUMN locked_by    VARCHAR(36) NULL,                           -- the team member typing a reply right now
  ADD COLUMN locked_until DATETIME(3) NULL,
  ADD COLUMN updated_at   DATETIME(3) NULL ON UPDATE CURRENT_TIMESTAMP(3),
  ADD KEY idx_contacts_status (org_id, conv_status, last_in_at),
  ADD KEY idx_contacts_email (org_id, email),
  ADD KEY idx_contacts_team (org_id, team_id),
  ADD CONSTRAINT chk_contacts_status CHECK (conv_status IN ('open','pending','resolved')),
  ADD CONSTRAINT chk_contacts_priority CHECK (priority IN ('low','normal','high','urgent'));

-- Custom fields an organization adds to its contacts (e.g. Grade, School, Preferred batch).
CREATE TABLE wa_contact_fields (
  id         VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id     VARCHAR(36) NOT NULL,
  field_key  VARCHAR(40) NOT NULL,
  label      VARCHAR(60) NOT NULL,
  type       VARCHAR(10) NOT NULL DEFAULT 'text',                     -- text | number | date | select | yesno
  options    JSON NULL,                                               -- for select
  position   SMALLINT NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_contact_field (org_id, field_key),
  CONSTRAINT fk_cfield_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_cfield_type CHECK (type IN ('text','number','date','select','yesno'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Saved lists of contacts (e.g. "Summer camp 2026 enquiries"), used for campaigns.
CREATE TABLE wa_lists (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  name        VARCHAR(80) NOT NULL,
  description VARCHAR(200) NULL,
  created_by  VARCHAR(36) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_wa_list_name (org_id, name),
  CONSTRAINT fk_walist_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE wa_list_members (
  list_id  VARCHAR(36) NOT NULL,
  org_id   VARCHAR(36) NOT NULL,
  phone    VARCHAR(40) NOT NULL,
  added_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (list_id, phone),
  KEY idx_walm_phone (org_id, phone),
  CONSTRAINT fk_walm_list FOREIGN KEY (list_id) REFERENCES wa_lists(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Inbox teams (e.g. Admissions, Fees, Support): chats can be routed to a team, and shared among its members who are available.
CREATE TABLE inbox_teams (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  name        VARCHAR(60) NOT NULL,
  keywords    VARCHAR(300) NULL,                                      -- comma-separated: a new chat whose first message has one goes to this team
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_inbox_team (org_id, name),
  CONSTRAINT fk_inbox_team_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE inbox_team_members (
  team_id VARCHAR(36) NOT NULL,
  user_id VARCHAR(36) NOT NULL,
  PRIMARY KEY (team_id, user_id),
  CONSTRAINT fk_itm_team FOREIGN KEY (team_id) REFERENCES inbox_teams(id) ON DELETE CASCADE,
  CONSTRAINT fk_itm_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Whether a team member is taking chats right now (auto-assignment skips people who are away).
CREATE TABLE inbox_agent_status (
  org_id     VARCHAR(36) NOT NULL,
  user_id    VARCHAR(36) NOT NULL,
  status     VARCHAR(10) NOT NULL DEFAULT 'available',              -- available | busy | away
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (org_id, user_id),
  CONSTRAINT chk_agent_status CHECK (status IN ('available','busy','away'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
