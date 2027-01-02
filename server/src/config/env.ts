import 'dotenv/config';
import { z } from 'zod';

/** An empty value in the host's environment panel means "not set", not "invalid". */
const blank = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(4000),
  // Either one URL ...
  DATABASE_URL: z.string().optional(),
  // ... or separate fields (easier: no URL-encoding of special characters in the password)
  DB_HOST: z.string().default('127.0.0.1'),
  DB_PORT: z.coerce.number().default(3306),
  DB_USER: z.string().optional(),
  DB_PASSWORD: z.string().optional(),
  DB_NAME: z.string().optional(),
  DATABASE_SSL: z.enum(['true', 'false']).default('false'),
  DATABASE_POOL_MAX: z.coerce.number().default(10),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  ENGAGE_SECRET_KEY: z.preprocess(blank, z.string().min(32, 'ENGAGE_SECRET_KEY must be at least 32 characters').optional()),   // Phase 38: encrypts WhatsApp tokens at rest
  ACCESS_TOKEN_TTL_MIN: z.coerce.number().default(15),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().default(7),
  BCRYPT_COST: z.coerce.number().min(4).max(15).default(12),
  CORS_ORIGINS: z.string().default('http://localhost:5173'),
  COOKIE_DOMAIN: z.string().optional(),
  TRUST_PROXY: z.enum(['true', 'false']).default('false'),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().default(60_000),
  RATE_LIMIT_MAX: z.coerce.number().default(300),
  LOGIN_RATE_LIMIT_MAX: z.coerce.number().default(10),
  MAX_FAILED_LOGINS: z.coerce.number().default(8),
  LOCKOUT_MINUTES: z.coerce.number().default(15),
  LOG_LEVEL: z.string().default('info'),
  // Max size of one uploaded file. Files are stored in the database, so keep this below your
  // MySQL max_allowed_packet / 2 (a binary value is sent as hex). 5 MB is safe on Hostinger.
  UPLOAD_MAX_MB: z.coerce.number().min(1).max(20).default(5),
  // WhatsApp via AiSensy (backend only; never sent to the browser). Without AISENSY_API_KEY nothing is sent and the UI says so.
  AISENSY_API_KEY: z.preprocess(blank, z.string().optional()),
  AISENSY_BASE_URL: z.preprocess(blank, z.string().url().default('https://backend.aisensy.com')),
  AISENSY_WA_NUMBER: z.preprocess(blank, z.string().optional()),
  // Delivery-status webhooks are accepted only at /api/webhooks/aisensy/<this secret>. Use a long random value.
  AISENSY_WEBHOOK_SECRET: z.preprocess(blank, z.string().min(16, 'must be at least 16 characters').optional()),
  AISENSY_CAMPAIGN_PATH: z.preprocess(blank, z.string().startsWith('/').default('/campaign/t1/api/v2')),
  // Which WhatsApp provider sends: aisensy (default) or meta (WhatsApp Cloud API directly; webhooks are free).
  WHATSAPP_PROVIDER: z.enum(['aisensy', 'meta']).default('aisensy'),
  META_WA_TOKEN: z.preprocess(blank, z.string().optional()),             // permanent system-user access token
  META_PHONE_NUMBER_ID: z.preprocess(blank, z.string().regex(/^\d{5,25}$/, 'digits only').optional()),
  META_APP_SECRET: z.preprocess(blank, z.string().min(8).optional()),    // signs webhook calls (X-Hub-Signature-256)
  META_VERIFY_TOKEN: z.preprocess(blank, z.string().min(8).optional()),  // you choose it; Meta echoes it when you save the webhook
  META_API_BASE: z.preprocess(blank, z.string().url().default('https://graph.facebook.com')),   // tests point this at a stand-in
  // Phase 50: Meta's WhatsApp pricing page. Rate cards are read from the links on it (Rate card → Update from Meta, and once a day).
  META_PRICING_URL: z.preprocess(blank, z.string().url().default('https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing')),
  META_API_VERSION: z.preprocess(blank, z.string().regex(/^v\d+\.\d+$/).default('v21.0')),
  META_APP_ID: z.preprocess(blank, z.string().regex(/^\d{5,25}$/, 'digits only').optional()),   // Phase 38: needed to upload sample files for photo / video / document template headers
  META_WABA_ID: z.preprocess(blank, z.string().regex(/^\d{5,25}$/, 'digits only').optional()),   // WhatsApp Business Account id (Click-to-WhatsApp ad conversions)
  META_PAGE_TOKEN: z.preprocess(blank, z.string().min(20).optional()),   // Phase 32: Page access token for Instagram / Facebook messages
  META_PAGE_ORG: z.preprocess(blank, z.string().regex(/^[a-z0-9-]{2,80}$/, 'a school slug').optional()),   // which school Instagram / Facebook messages belong to (default: the first school with bots on)
  META_TEMPLATE_LANGUAGE: z.preprocess(blank, z.string().regex(/^[a-z]{2}(_[A-Z]{2})?$/).default('en')),
  WHATSAPP_RATE_PER_SECOND: z.coerce.number().min(0.1).max(50).default(5),
  // The campaign sender runs inside this process. Set to false to run it elsewhere.
  // Online fee payments via Razorpay Payment Links (backend only). Without the key id + secret the app records manual payments only.
  RAZORPAY_KEY_ID: z.preprocess(blank, z.string().optional()),
  RAZORPAY_KEY_SECRET: z.preprocess(blank, z.string().optional()),
  RAZORPAY_BASE_URL: z.preprocess(blank, z.string().url().default('https://api.razorpay.com')),
  // Phase 63
  MSG91_API_BASE: z.preprocess(blank, z.string().url().default('https://control.msg91.com')),   // SMS fallback (key per organization, saved encrypted)
  GOOGLE_SA_EMAIL: z.preprocess(blank, z.string().email().optional()),          // service account that creates Google Meet links for counselling
  GOOGLE_SA_KEY: z.preprocess(blank, z.string().min(100).optional()),           // its private key (PEM; \n allowed)
  GOOGLE_IMPERSONATE: z.preprocess(blank, z.string().email().optional()),       // the Workspace user whose calendar holds the events (domain-wide delegation)
  GOOGLE_CALENDAR_ID: z.preprocess(blank, z.string().max(200).default('primary')),
  GOOGLE_OAUTH_URL: z.preprocess(blank, z.string().url().default('https://oauth2.googleapis.com/token')),
  GOOGLE_API_BASE: z.preprocess(blank, z.string().url().default('https://www.googleapis.com')),
  FACE_AWS_REGION: z.preprocess(blank, z.string().regex(/^[a-z]{2}-[a-z]+-\d$/).optional()),   // face check-in: AWS Rekognition CompareFaces
  FACE_AWS_KEY_ID: z.preprocess(blank, z.string().min(16).optional()),
  FACE_AWS_SECRET: z.preprocess(blank, z.string().min(20).optional()),
  FACE_AWS_ENDPOINT: z.preprocess(blank, z.string().url().optional()),          // tests point this at a stand-in
  // Phase 43: Cashfree Payment Links (organizations connect their own Cashfree account; sandbox accounts use CASHFREE_SANDBOX_URL)
  CASHFREE_BASE_URL: z.preprocess(blank, z.string().url().default('https://api.cashfree.com/pg')),
  SHOPIFY_API_VERSION: z.preprocess(blank, z.string().regex(/^\d{4}-\d{2}$/).default('2026-07')),
  CASHFREE_SANDBOX_URL: z.preprocess(blank, z.string().url().default('https://sandbox.cashfree.com/pg')),
  // Webhooks are accepted at /api/webhooks/razorpay only with a valid X-Razorpay-Signature made with this secret.
  // Ad conversions (Phase 26): sent from the server, no personal data. Leave empty to switch off.
  META_PIXEL_ID: z.preprocess(blank, z.string().regex(/^\d{5,25}$/, 'digits only').optional()),
  META_CAPI_TOKEN: z.preprocess(blank, z.string().min(10).optional()),
  META_TEST_EVENT_CODE: z.preprocess(blank, z.string().max(40).optional()),
  GA4_MEASUREMENT_ID: z.preprocess(blank, z.string().regex(/^G-[A-Z0-9]{4,20}$/, 'like G-XXXXXXX').optional()),
  GA4_API_SECRET: z.preprocess(blank, z.string().min(6).optional()),
  RAZORPAY_WEBHOOK_SECRET: z.preprocess(blank, z.string().min(8, 'must be at least 8 characters').optional()),
  // AI counsellor (Phase 29): Claude drafts follow-ups and, if switched on per organization, answers parents' WhatsApp questions. Backend only.
  ANTHROPIC_API_KEY: z.preprocess(blank, z.string().min(10).optional()),
  AI_MODEL: z.preprocess(blank, z.string().regex(/^[a-z0-9.-]{3,60}$/).default('claude-sonnet-5-6')),
  /** Cheaper model for reading jobs (cards, bills, payment screenshots, inbox intent tags). Set it equal to AI_MODEL to turn the split off. */
  AI_FAST_MODEL: z.preprocess(blank, z.string().regex(/^[a-z0-9.-]{3,60}$/).default('claude-haiku-5-5')),
  // Phase 37: voice notes in the WhatsApp inbox are written out as text. Sarvam (Indian languages: Telugu, Hindi …) or OpenAI. Backend only.
  TRANSCRIBE_PROVIDER: z.preprocess(blank, z.enum(['sarvam', 'openai', 'off']).default('off')),
  SARVAM_API_KEY: z.preprocess(blank, z.string().min(10).optional()),
  OPENAI_API_KEY: z.preprocess(blank, z.string().min(10).optional()),
  // Phase 42: Gemini for AI agents (optional; organizations can also save their own keys). Backend only.
  GEMINI_API_KEY: z.preprocess(blank, z.string().min(10).optional()),
  // Phase 44: Robokalam's own subscription billing (a separate Razorpay account from any school's fee collection), and monitoring
  SAAS_RAZORPAY_KEY_ID: z.preprocess(blank, z.string().optional()),
  SAAS_RAZORPAY_KEY_SECRET: z.preprocess(blank, z.string().optional()),
  SAAS_RAZORPAY_WEBHOOK_SECRET: z.preprocess(blank, z.string().min(8, 'must be at least 8 characters').optional()),
  METRICS_TOKEN: z.preprocess(blank, z.string().min(24, 'must be at least 24 characters').optional()),
  WA_MEDIA_MAX_MB: z.coerce.number().int().min(1).max(64).default(16),
  // File storage (Phase 46). Without these, uploads stay in the database as before. With them, new uploads go to an S3-compatible bucket
  // (Cloudflare R2, AWS S3, Backblaze B2, Wasabi…) and robot videos become possible. Backend only: the keys never reach the browser.
  STORAGE_S3_ENDPOINT: z.preprocess(blank, z.string().url().optional()),           // e.g. https://<account>.r2.cloudflarestorage.com or https://s3.ap-south-1.amazonaws.com
  STORAGE_S3_BUCKET: z.preprocess(blank, z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, 'must be a valid bucket name').optional()),
  STORAGE_S3_REGION: z.preprocess(blank, z.string().max(40).default('auto')),
  STORAGE_S3_ACCESS_KEY_ID: z.preprocess(blank, z.string().min(8).optional()),
  STORAGE_S3_SECRET_ACCESS_KEY: z.preprocess(blank, z.string().min(16).optional()),
  STORAGE_S3_PATH_STYLE: z.enum(['true', 'false']).default('true'),
  // Cloudflare R2 shortcut: with the account ID set and STORAGE_S3_ENDPOINT empty, the endpoint is https://<id>.r2.cloudflarestorage.com
  // (or <id>.eu.… / <id>.fedramp.… for a bucket created in that jurisdiction). Region stays 'auto'.
  STORAGE_R2_ACCOUNT_ID: z.preprocess(blank, z.string().regex(/^[0-9a-f]{32}$/, 'must be the 32-character Cloudflare account ID').optional()),
  STORAGE_R2_JURISDICTION: z.enum(['default', 'eu', 'fedramp']).default('default'),
  // Phase 47: nightly backup of uploaded files to Google Drive. An OAuth client (type "Web application") from Google Cloud Console with
  // the redirect URI <APP_URL>/api/platform/backup/google/callback. Only the drive.file scope is used: the app can see and change only
  // the files it created itself, nothing else in the Drive. Backend only.
  GOOGLE_DRIVE_CLIENT_ID: z.preprocess(blank, z.string().regex(/\.apps\.googleusercontent\.com$/, 'must end with .apps.googleusercontent.com').optional()),
  GOOGLE_DRIVE_CLIENT_SECRET: z.preprocess(blank, z.string().min(10).optional()),
  VIDEO_MAX_MB: z.coerce.number().int().min(5).max(1024).default(200),
  // Zoom (Server-to-Server OAuth app): creates meetings and receives join/leave/recording webhooks. Backend only.
  ZOOM_ACCOUNT_ID: z.preprocess(blank, z.string().optional()),
  ZOOM_CLIENT_ID: z.preprocess(blank, z.string().optional()),
  ZOOM_CLIENT_SECRET: z.preprocess(blank, z.string().optional()),
  ZOOM_WEBHOOK_SECRET_TOKEN: z.preprocess(blank, z.string().min(8, 'must be at least 8 characters').optional()),
  ZOOM_HOST_USER: z.preprocess(blank, z.string().default('me')),
  ZOOM_API_URL: z.preprocess(blank, z.string().url().default('https://api.zoom.us')),
  ZOOM_OAUTH_URL: z.preprocess(blank, z.string().url().default('https://zoom.us')),
  // E-mail (SMTP). Without SMTP_HOST nothing is sent and the app says so (password reset then asks people to contact their administrator).
  SMTP_HOST: z.preprocess(blank, z.string().optional()),
  SMTP_PORT: z.preprocess(blank, z.coerce.number().int().min(1).max(65535).default(587)),
  SMTP_SECURE: z.preprocess(blank, z.enum(['true', 'false']).default('false')),
  SMTP_USER: z.preprocess(blank, z.string().optional()),
  SMTP_PASSWORD: z.preprocess(blank, z.string().optional()),
  SMTP_FROM: z.preprocess(blank, z.string().max(200).optional()),
  EMAIL_WORKER: z.enum(['true', 'false']).default('true'),
  // Web push (phone/desktop notifications for the installed app). Generate keys once with: npx web-push generate-vapid-keys
  VAPID_PUBLIC_KEY: z.preprocess(blank, z.string().max(200).optional()),
  VAPID_PRIVATE_KEY: z.preprocess(blank, z.string().max(200).optional()),
  VAPID_SUBJECT: z.preprocess(blank, z.string().max(200).optional()),
  PUSH_WORKER: z.enum(['true', 'false']).default('true'),
  // Public address of the app (used in e-mail links, calendar feeds and certificate QR codes). Default: the first https origin in CORS_ORIGINS.
  APP_URL: z.preprocess(blank, z.string().url().optional()),
  // Daily-ish clean-up of expired sessions, unattached uploads and old webhook payloads (see modules/system/maintenance.ts).
  MAINTENANCE: z.enum(['true', 'false']).default('true'),
  // Phase 54: the app's own daily database backup. BACKUP_DIR is where the files are kept on this server (outside the web root);
  // BACKUP_PASSPHRASE (12+ characters) encrypts them and is required: the backup holds children's personal data. A copy also goes to the
  // S3-compatible store when one is set up. BACKUP_WORKER=false switches the automatic run off on this server.
  BACKUP_DIR: z.preprocess(blank, z.string().max(400).optional()),
  BACKUP_PASSPHRASE: z.preprocess(blank, z.string().max(200).optional()),
  BACKUP_WORKER: z.enum(['true', 'false']).default('true'),
  // Phase 55: once a month the newest backup is restored into this scratch database (it is emptied before and after), to prove the
  // backups can really be restored. Leave blank to skip. It must not be the app's own database; the database user needs rights on it.
  RESTORE_CHECK_DATABASE: z.preprocess(blank, z.string().regex(/^[A-Za-z0-9_]{1,64}$/, 'Letters, digits and _ only.').optional()),
  // Phase 46: how long a signed-in caller is remembered between requests on one server (0 = check the database every time).
  AUTH_CACHE_SECONDS: z.coerce.number().int().min(0).max(60).default(10),
  COMMS_WORKER: z.enum(['true', 'false']).default('true'),
  // Automatic reminders (fee due/overdue, class, absence) are queued by a pass every 5 minutes inside the comms worker.
  REMINDERS: z.enum(['true', 'false']).default('true'),
  // Apply migrations and create the owner login on start (idempotent). Set to false to run them manually.
  AUTO_MIGRATE: z.enum(['true', 'false']).default('true'),
  SUPER_ADMIN_EMAIL: z.string().optional(),
  SUPER_ADMIN_PASSWORD: z.string().optional(),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  // Never print values — only which variables are wrong.
  const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('\n  ');
  console.error(`Invalid environment configuration:\n  ${problems}`);
  process.exit(1);
}

export const env = parsed.data;

export interface DbConfig { host: string; port: number; user: string; password: string; database: string }
function dbConfig(): DbConfig {
  const e = parsed.data!;
  if (e.DB_USER && e.DB_NAME) {
    return { host: e.DB_HOST, port: e.DB_PORT, user: e.DB_USER, password: e.DB_PASSWORD ?? '', database: e.DB_NAME };
  }
  if (e.DATABASE_URL) {
    let u: URL;
    try { u = new URL(e.DATABASE_URL); } catch {
      console.error('Invalid environment configuration:\n  DATABASE_URL is not a valid URL. A password with symbols (@ : / # ? %) must be URL-encoded — or use DB_HOST, DB_USER, DB_PASSWORD and DB_NAME instead.');
      process.exit(1);
    }
    if (u.protocol !== 'mysql:') { console.error('Invalid environment configuration:\n  DATABASE_URL must start with mysql://'); process.exit(1); }
    return { host: u.hostname, port: Number(u.port || 3306), user: decodeURIComponent(u.username), password: decodeURIComponent(u.password), database: decodeURIComponent(u.pathname.slice(1)) };
  }
  console.error('Invalid environment configuration:\n  Set DB_USER, DB_PASSWORD and DB_NAME (and DB_HOST if needed), or DATABASE_URL.');
  process.exit(1);
}
export const db = dbConfig();
export const isProd = env.NODE_ENV === 'production';
export const isTest = env.NODE_ENV === 'test';
export const corsOrigins = env.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
