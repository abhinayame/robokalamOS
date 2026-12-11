-- Phase 50: WhatsApp prices from Meta's own published rate card.
-- Which country a phone number belongs to, and which Meta pricing market (a country, a "Rest of ..." region or Other) it is charged as.
-- Read from Meta's pricing page on every update, so it follows Meta when a country moves between regions.
CREATE TABLE wa_pricing_markets (
  country      CHAR(2) NOT NULL PRIMARY KEY,
  country_name VARCHAR(80) NOT NULL,
  prefixes     VARCHAR(200) NOT NULL,            -- calling code(s) with area codes where Meta lists them, comma separated: 91 | 1809,1829
  meta_market  VARCHAR(80) NOT NULL,             -- the market name on Meta's rate card (India, Rest of Africa, North America ...)
  updated_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Each organization's link to Meta's rate card: which currency, whether to keep it updated, and what the last update found.
CREATE TABLE wa_rate_sources (
  org_id              VARCHAR(36) NOT NULL PRIMARY KEY,
  currency            CHAR(3) NOT NULL DEFAULT 'INR',
  auto_update         TINYINT(1) NOT NULL DEFAULT 1,
  last_checked_at     DATETIME(3) NULL,
  last_ok_at          DATETIME(3) NULL,
  last_error          VARCHAR(300) NULL,
  effective_from      DATE NULL,                 -- the rate card in force that the last update read
  next_effective_from DATE NULL,                 -- an announced future rate card, if Meta published one
  rows_saved          INT NOT NULL DEFAULT 0,
  file_url            VARCHAR(1000) NULL,
  updated_by          VARCHAR(36) NULL,
  CONSTRAINT fk_wa_rate_src_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Where each rate came from: typed in by a person, or read from Meta's rate card.
ALTER TABLE wa_rate_cards ADD COLUMN source VARCHAR(10) NOT NULL DEFAULT 'manual';
