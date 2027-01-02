-- Ad Autopilot: Meta ads for weekend batches, area audiences, AI-written ads from real batch facts, approval before spend,
-- daily rules (pause waste, stop when seats are full, monthly cap) and an AI agent that suggests changes.
CREATE TABLE ad_autopilot_settings (
  org_id             VARCHAR(36) NOT NULL PRIMARY KEY,
  ad_account_id      VARCHAR(30) NULL,            -- digits only, without "act_"
  page_id            VARCHAR(30) NULL,
  instagram_user_id  VARCHAR(30) NULL,
  token_sealed       TEXT NULL,                   -- system-user token with ads_management, sealed; never returned
  wa_number          VARCHAR(20) NULL,            -- WhatsApp number for click-to-WhatsApp ads
  privacy_url        VARCHAR(300) NULL,           -- needed on Meta instant forms
  monthly_cap_paise  BIGINT NOT NULL DEFAULT 0,   -- 0 = no ads can be started
  max_daily_paise    BIGINT NOT NULL DEFAULT 0,   -- highest daily budget any campaign may get
  cpl_cap_paise      BIGINT NOT NULL DEFAULT 0,   -- cost per lead above which an ad is paused (0 = off)
  judge_after_paise  BIGINT NOT NULL DEFAULT 50000,   -- spend an ad may use before it is judged
  auto_pause         BOOLEAN NOT NULL DEFAULT TRUE,
  auto_scale         BOOLEAN NOT NULL DEFAULT FALSE,  -- raising budgets automatically (still within the caps)
  updated_by         VARCHAR(36) NULL,
  updated_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_aps_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE ad_audiences (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  name        VARCHAR(120) NOT NULL,
  grade_min   TINYINT NOT NULL,
  grade_max   TINYINT NOT NULL,
  age_min     TINYINT NOT NULL,                   -- the parents' ages: Meta ads never target children
  age_max     TINYINT NOT NULL,
  places      JSON NOT NULL,                      -- [{name, lat, lng, radius_km}]
  interests   JSON NULL,                          -- [{id, name}] from Meta's interest search
  reach_low   BIGINT NULL, reach_high BIGINT NULL, reach_at DATETIME(3) NULL,
  created_by  VARCHAR(36) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  deleted_at  DATETIME(3) NULL,
  KEY idx_aa_org (org_id),
  CONSTRAINT fk_aa_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_aa_grades CHECK (grade_min BETWEEN 1 AND 12 AND grade_max BETWEEN grade_min AND 12),
  CONSTRAINT chk_aa_ages CHECK (age_min >= 21 AND age_max <= 65 AND age_max >= age_min)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE ad_campaigns (
  id                 VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id             VARCHAR(36) NOT NULL,
  audience_id        VARCHAR(36) NOT NULL,
  name               VARCHAR(120) NOT NULL,
  batch_ids          JSON NOT NULL,
  destination        VARCHAR(12) NOT NULL,        -- lead_form | whatsapp
  lead_form_id       VARCHAR(30) NULL,
  image_url          VARCHAR(500) NOT NULL,
  daily_paise        BIGINT NOT NULL,
  start_date         DATE NOT NULL,
  end_date           DATE NULL,
  status             VARCHAR(12) NOT NULL DEFAULT 'draft',   -- draft | ready | live | paused | ended | failed
  meta_campaign_id   VARCHAR(30) NULL,
  meta_adset_id      VARCHAR(30) NULL,
  error              VARCHAR(500) NULL,
  paused_reason      VARCHAR(300) NULL,
  created_by         VARCHAR(36) NULL,
  launched_by        VARCHAR(36) NULL, launched_at DATETIME(3) NULL,
  created_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_ac_org (org_id, status),
  CONSTRAINT fk_ac_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_ac_dest CHECK (destination IN ('lead_form','whatsapp')),
  CONSTRAINT chk_ac_status CHECK (status IN ('draft','ready','live','paused','ended','failed'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE ad_creatives (
  id               VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id           VARCHAR(36) NOT NULL,
  campaign_id      VARCHAR(36) NOT NULL,
  language         VARCHAR(5) NOT NULL,
  angle            VARCHAR(80) NULL,
  headline         VARCHAR(60) NOT NULL,
  primary_text     VARCHAR(600) NOT NULL,
  description      VARCHAR(60) NULL,
  source           VARCHAR(6) NOT NULL DEFAULT 'ai',   -- ai | staff
  status           VARCHAR(10) NOT NULL DEFAULT 'draft',   -- draft | approved | rejected | live | paused
  meta_creative_id VARCHAR(30) NULL,
  meta_ad_id       VARCHAR(30) NULL,
  paused_reason    VARCHAR(300) NULL,
  approved_by      VARCHAR(36) NULL,
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_acr_campaign (campaign_id),
  KEY idx_acr_ad (meta_ad_id),
  CONSTRAINT fk_acr_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_acr_status CHECK (status IN ('draft','approved','rejected','live','paused'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE ad_insights_daily (
  creative_id  VARCHAR(36) NOT NULL,
  day          DATE NOT NULL,
  org_id       VARCHAR(36) NOT NULL,
  campaign_id  VARCHAR(36) NOT NULL,
  spend_paise  BIGINT NOT NULL DEFAULT 0,
  impressions  INT NOT NULL DEFAULT 0,
  reach        INT NOT NULL DEFAULT 0,
  clicks       INT NOT NULL DEFAULT 0,
  meta_leads   INT NOT NULL DEFAULT 0,          -- as Meta reports them
  synced_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (creative_id, day),
  KEY idx_aid_campaign (campaign_id, day)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE ad_autopilot_log (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  campaign_id  VARCHAR(36) NULL,
  creative_id  VARCHAR(36) NULL,
  source       VARCHAR(6) NOT NULL,             -- rule | agent | staff
  action       VARCHAR(20) NOT NULL,            -- pause_ad | pause_campaign | set_budget | new_ads | keep | note
  reason       VARCHAR(600) NOT NULL,
  numbers      JSON NULL,
  budget_paise BIGINT NULL,
  state        VARCHAR(10) NOT NULL,            -- done | suggested | applied | dismissed | failed
  decided_by   VARCHAR(36) NULL, decided_at DATETIME(3) NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_apl_org (org_id, created_at),
  CONSTRAINT chk_apl_state CHECK (state IN ('done','suggested','applied','dismissed','failed'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
