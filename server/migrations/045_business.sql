-- Phase 43 (Engage business features): catalog, orders and payment links, online stores, click-to-chat links, form responses,
-- scheduled reports, developer API keys and outgoing webhooks. New tables only; nothing existing changes.

-- Payment gateways an organization connects itself (secrets encrypted). Without one, the server's Razorpay account is used if set.
CREATE TABLE pay_gateways (
  org_id               VARCHAR(36) NOT NULL,
  provider             VARCHAR(10) NOT NULL,                  -- razorpay | cashfree
  key_id               VARCHAR(120) NOT NULL,                 -- Razorpay key id / Cashfree client id (not secret)
  secret_enc           TEXT NOT NULL,
  webhook_secret_enc   TEXT NULL,                             -- Razorpay webhook secret (Cashfree signs with the client secret)
  sandbox              BOOLEAN NOT NULL DEFAULT FALSE,
  updated_by           VARCHAR(36) NULL,
  updated_at           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (org_id, provider),
  CONSTRAINT fk_pg_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_pg_provider CHECK (provider IN ('razorpay','cashfree'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE shop_settings (
  org_id             VARCHAR(36) NOT NULL PRIMARY KEY,
  gateway            VARCHAR(10) NULL,                         -- razorpay | cashfree | NULL (server's Razorpay)
  cod_enabled        BOOLEAN NOT NULL DEFAULT FALSE,
  cod_max            DECIMAL(12,2) NULL,                       -- largest order allowed as cash on delivery
  link_hours         INT NOT NULL DEFAULT 48,
  order_prefix       VARCHAR(8) NOT NULL DEFAULT 'ORD',
  next_no            INT NOT NULL DEFAULT 1001,
  updated_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_ss_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Online stores whose products and orders come in (Shopify, WooCommerce). Keys encrypted.
CREATE TABLE shop_stores (
  id                  VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id              VARCHAR(36) NOT NULL,
  kind                VARCHAR(12) NOT NULL,                    -- shopify | woocommerce
  name                VARCHAR(120) NOT NULL,
  base_url            VARCHAR(300) NOT NULL,
  key_enc             TEXT NOT NULL,                           -- Shopify admin token, or WooCommerce "key:secret"
  webhook_secret_enc  TEXT NULL,
  products            INT NOT NULL DEFAULT 0,
  last_sync_at        DATETIME(3) NULL,
  last_error          VARCHAR(300) NULL,
  created_by          VARCHAR(36) NULL,
  created_at          DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_st_org (org_id),
  CONSTRAINT fk_st_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT chk_st_kind CHECK (kind IN ('shopify','woocommerce'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The catalog. The SKU matches the "retailer id" of a Meta catalog item, so WhatsApp carts map to these products and prices.
CREATE TABLE shop_products (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  sku          VARCHAR(64) NOT NULL,
  name         VARCHAR(200) NOT NULL,
  description  TEXT NULL,
  price        DECIMAL(12,2) NOT NULL,
  stock        INT NULL,                                       -- NULL: not tracked
  image_url    VARCHAR(500) NULL,
  url          VARCHAR(500) NULL,
  active       BOOLEAN NOT NULL DEFAULT TRUE,
  source       VARCHAR(12) NOT NULL DEFAULT 'manual',          -- manual | shopify | woocommerce
  store_id     VARCHAR(36) NULL,
  external_id  VARCHAR(64) NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_sp_sku (org_id, sku),
  KEY idx_sp_store (store_id),
  CONSTRAINT fk_sp_org FOREIGN KEY (org_id) REFERENCES organizations(id),
  CONSTRAINT fk_sp_store FOREIGN KEY (store_id) REFERENCES shop_stores(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Orders. "paid" only after the payment provider's signed webhook or its API says so (or a store's signed order webhook, or staff
-- recording cash collected for cash on delivery).
CREATE TABLE shop_orders (
  id                   VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id               VARCHAR(36) NOT NULL,
  number               VARCHAR(24) NOT NULL,
  phone                VARCHAR(40) NULL,
  name                 VARCHAR(120) NULL,
  items                JSON NOT NULL,                           -- [{product_id, sku, name, price, qty}]
  total                DECIMAL(12,2) NOT NULL,
  currency             VARCHAR(3) NOT NULL DEFAULT 'INR',
  status               VARCHAR(16) NOT NULL,                    -- awaiting_payment | cod | paid | fulfilled | cancelled | expired
  payment_method       VARCHAR(10) NOT NULL,                    -- link | cod | store
  gateway              VARCHAR(10) NULL,                        -- razorpay | cashfree | server
  provider_link_id     VARCHAR(80) NULL,
  pay_url              VARCHAR(400) NULL,
  link_expires_at      DATETIME(3) NULL,
  provider_payment_id  VARCHAR(80) NULL,
  paid_amount          DECIMAL(12,2) NULL,
  paid_at              DATETIME(3) NULL,
  paid_note            VARCHAR(200) NULL,
  source               VARCHAR(14) NOT NULL,                    -- manual | whatsapp_cart | api | shopify | woocommerce
  store_id             VARCHAR(36) NULL,
  external_id          VARCHAR(64) NULL,
  address              VARCHAR(500) NULL,
  note                 VARCHAR(500) NULL,
  created_by           VARCHAR(36) NULL,
  created_at           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at           DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_so_no (org_id, number),
  UNIQUE KEY uq_so_link (gateway, provider_link_id),
  UNIQUE KEY uq_so_ext (store_id, external_id),
  KEY idx_so_org (org_id, created_at),
  KEY idx_so_phone (org_id, phone),
  CONSTRAINT fk_so_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE shop_order_events (
  id         BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  order_id   VARCHAR(36) NOT NULL,
  kind       VARCHAR(20) NOT NULL,
  detail     VARCHAR(500) NULL,
  by_user    VARCHAR(36) NULL,
  at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_soe (order_id, id),
  CONSTRAINT fk_soe_order FOREIGN KEY (order_id) REFERENCES shop_orders(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Click-to-chat: wa.me links, QR codes and the website widget. Clicks are counted by our redirect (not by Meta).
CREATE TABLE chat_links (
  id             VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id         VARCHAR(36) NOT NULL,
  code           VARCHAR(12) NOT NULL,
  name           VARCHAR(120) NOT NULL,
  phone          VARCHAR(20) NOT NULL,                          -- digits only, with country code
  prefill        VARCHAR(500) NULL,
  widget         JSON NULL,                                     -- {color, position, greeting}
  active         BOOLEAN NOT NULL DEFAULT TRUE,
  created_by     VARCHAR(36) NULL,
  created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_cl_code (code),
  KEY idx_cl_org (org_id),
  CONSTRAINT fk_cl_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE chat_link_clicks (
  id        BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  link_id   VARCHAR(36) NOT NULL,
  via       VARCHAR(8) NOT NULL,                                -- link | qr | widget
  at        DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_clc (link_id, at),
  CONSTRAINT fk_clc_link FOREIGN KEY (link_id) REFERENCES chat_links(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Every submitted WhatsApp form (Meta Flow), kept as answered.
CREATE TABLE wa_form_responses (
  id          BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  phone       VARCHAR(40) NOT NULL,
  flow_id     VARCHAR(36) NULL,
  step_id     VARCHAR(40) NOT NULL,
  form_name   VARCHAR(120) NULL,
  data        JSON NOT NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_wfr (org_id, step_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE report_schedules (
  id           VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id       VARCHAR(36) NOT NULL,
  name         VARCHAR(120) NOT NULL,
  frequency    VARCHAR(8) NOT NULL,                             -- weekly | monthly
  format       VARCHAR(4) NOT NULL,                             -- csv | xlsx | pdf
  recipients   JSON NOT NULL,
  active       BOOLEAN NOT NULL DEFAULT TRUE,
  next_at      DATETIME(3) NOT NULL,
  last_sent_at DATETIME(3) NULL,
  created_by   VARCHAR(36) NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_rs_due (active, next_at),
  CONSTRAINT fk_rs_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Developer API keys: only a SHA-256 hash is stored; the key is shown once. Each key has scopes and belongs to one organization.
CREATE TABLE dev_api_keys (
  id            VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id        VARCHAR(36) NOT NULL,
  name          VARCHAR(80) NOT NULL,
  prefix        VARCHAR(16) NOT NULL,
  key_hash      CHAR(64) NOT NULL,
  scopes        JSON NOT NULL,
  last_used_at  DATETIME(3) NULL,
  revoked_at    DATETIME(3) NULL,
  created_by    VARCHAR(36) NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_dak_hash (key_hash),
  KEY idx_dak_org (org_id),
  CONSTRAINT fk_dak_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Outgoing webhooks (an HTTPS endpoint, or rows appended to a Google Sheet) and every delivery attempt.
CREATE TABLE dev_webhooks (
  id          VARCHAR(36) NOT NULL PRIMARY KEY,
  org_id      VARCHAR(36) NOT NULL,
  name        VARCHAR(80) NOT NULL,
  kind        VARCHAR(14) NOT NULL DEFAULT 'http',               -- http | google_sheets
  url         VARCHAR(1000) NULL,
  events      JSON NOT NULL,
  secret_enc  TEXT NULL,                                          -- signing secret (http) or service-account JSON (google_sheets)
  sheet_id    VARCHAR(100) NULL,
  sheet_tab   VARCHAR(100) NULL,
  active      BOOLEAN NOT NULL DEFAULT TRUE,
  created_by  VARCHAR(36) NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_dw_org (org_id, active),
  CONSTRAINT fk_dw_org FOREIGN KEY (org_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE dev_deliveries (
  id              BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  org_id          VARCHAR(36) NOT NULL,
  webhook_id      VARCHAR(36) NOT NULL,
  event           VARCHAR(40) NOT NULL,
  payload         MEDIUMTEXT NOT NULL,
  status          VARCHAR(10) NOT NULL DEFAULT 'pending',          -- pending | delivered | dead
  attempts        INT NOT NULL DEFAULT 0,
  next_at         DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  response_status INT NULL,
  response_body   VARCHAR(500) NULL,
  error           VARCHAR(300) NULL,
  ms              INT NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  delivered_at    DATETIME(3) NULL,
  KEY idx_dd_due (status, next_at),
  KEY idx_dd_hook (webhook_id, id),
  CONSTRAINT fk_dd_hook FOREIGN KEY (webhook_id) REFERENCES dev_webhooks(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
