-- Phase 42 (Engage AI agents). An agent answers WhatsApp questions on one number (or all numbers) only from the organization's knowledge
-- base; when it is not sure enough, or the answer is not in the knowledge, it hands the chat to a person. Every AI call is metered.

-- Keys for AI providers, per organization (encrypted like WhatsApp tokens). The server's own key, if set, is used when none is saved.
CREATE TABLE ai_provider_keys (
  org_id      VARCHAR(36) NOT NULL,
  provider    VARCHAR(10) NOT NULL,                          -- claude | openai | gemini
  key_enc     TEXT NOT NULL,
  updated_by  VARCHAR(36) NULL,
  updated_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (org_id, provider),
  CONSTRAINT fk_aipk_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_aipk_provider CHECK (provider IN ('claude','openai','gemini'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE ai_agents (
  id                    VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id                VARCHAR(36) NOT NULL,
  name                  VARCHAR(80) NOT NULL,
  connection_id         VARCHAR(36) NULL,                    -- NULL: every number of the organization without its own agent
  provider              VARCHAR(10) NOT NULL DEFAULT 'claude',
  model                 VARCHAR(80) NOT NULL,
  instructions          TEXT NULL,                            -- tone, what it helps with; facts come only from the knowledge base
  languages             JSON NOT NULL,                        -- e.g. ["en","hi","te","ur"]
  confidence_threshold  DECIMAL(3,2) NOT NULL DEFAULT 0.70,
  handover_message      VARCHAR(500) NULL,
  monthly_answer_limit  INT NULL,
  active                BOOLEAN NOT NULL DEFAULT FALSE,
  created_by            VARCHAR(36) NULL,
  created_at            DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at            DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_aia_org (org_id, active),
  CONSTRAINT fk_aia_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_aia_provider CHECK (provider IN ('claude','openai','gemini'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Knowledge: FAQs, pasted text, web pages, PDF and Word files. agent_id NULL: shared by every agent of the organization.
CREATE TABLE kb_sources (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  agent_id    VARCHAR(36) NULL,
  kind        VARCHAR(8) NOT NULL,                            -- faq | text | url | pdf | docx
  title       VARCHAR(200) NOT NULL,
  url         VARCHAR(1000) NULL,
  status      VARCHAR(10) NOT NULL DEFAULT 'ready',          -- ready | failed
  error       VARCHAR(300) NULL,
  chars       INT NOT NULL DEFAULT 0,
  chunks      INT NOT NULL DEFAULT 0,
  created_by  VARCHAR(36) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_kbs_org (org_id, agent_id),
  CONSTRAINT fk_kbs_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_kbs_agent FOREIGN KEY (agent_id) REFERENCES ai_agents(id) ON DELETE CASCADE,
  CONSTRAINT chk_kbs_kind CHECK (kind IN ('faq','text','url','pdf','docx'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Passages searched with MySQL full-text search (retrieval stays in the database; no outside vector store).
CREATE TABLE kb_chunks (
  id         BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  source_id  VARCHAR(36) NOT NULL,
  org_id     VARCHAR(36) NOT NULL,
  ord        INT NOT NULL,
  heading    VARCHAR(200) NULL,
  body       TEXT NOT NULL,
  KEY idx_kbc_src (source_id, ord),
  KEY idx_kbc_org (org_id),
  FULLTEXT KEY ft_kbc (heading, body),
  CONSTRAINT fk_kbc_src FOREIGN KEY (source_id) REFERENCES kb_sources(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Every AI call: who, which model, tokens, and what happened (answered, handed over and why).
CREATE TABLE ai_usage (
  id             BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  org_id         VARCHAR(36) NOT NULL,
  agent_id       VARCHAR(36) NULL,
  provider       VARCHAR(10) NOT NULL,
  model          VARCHAR(80) NOT NULL,
  kind           VARCHAR(8) NOT NULL DEFAULT 'answer',        -- answer | test
  phone          VARCHAR(40) NULL,
  question       VARCHAR(500) NULL,
  outcome        VARCHAR(12) NOT NULL,                         -- answered | handover | error
  reason         VARCHAR(40) NULL,                             -- low_confidence | not_in_knowledge | ungrounded | limit | provider_error …
  confidence     DECIMAL(3,2) NULL,
  language       VARCHAR(5) NULL,
  input_tokens   INT NOT NULL DEFAULT 0,
  output_tokens  INT NOT NULL DEFAULT 0,
  ms             INT NULL,
  created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_aiu_org (org_id, created_at),
  KEY idx_aiu_agent (agent_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
