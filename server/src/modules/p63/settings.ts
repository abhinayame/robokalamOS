import { exec, queryOne, type Db } from '../../db/pool.js';

/** Phase 63 settings: one row per organization, created on first save. Defaults match the migration. */
export interface P63Settings {
  sms_provider: string | null; sms_authkey_enc: string | null; sms_sender: string | null; sms_fallback_on: boolean; sms_marketing_on: boolean;
  callback_on: boolean; callback_from: number; callback_to: number; callback_slot_min: number;
  wallet_on: boolean;
  counsel_on: boolean; counsel_days: number[]; counsel_from: number; counsel_to: number; counsel_slot_min: number; counsel_meeting_url: string | null;
  helper_on: boolean; helper_daily_limit: number;
  face_on: boolean; face_threshold: number;
  ig_comments_on: boolean;
  wa_catalog_id: string | null; wa_catalog_synced_at: Date | null; wa_catalog_error: string | null;
}
const DEFAULTS: P63Settings = {
  sms_provider: null, sms_authkey_enc: null, sms_sender: null, sms_fallback_on: false, sms_marketing_on: false,
  callback_on: false, callback_from: 10, callback_to: 19, callback_slot_min: 30, wallet_on: false,
  counsel_on: false, counsel_days: [1, 2, 3, 4, 5, 6], counsel_from: 10, counsel_to: 18, counsel_slot_min: 30, counsel_meeting_url: null,
  helper_on: false, helper_daily_limit: 20, face_on: false, face_threshold: 90, ig_comments_on: false,
  wa_catalog_id: null, wa_catalog_synced_at: null, wa_catalog_error: null,
};
const BOOLS = ['sms_fallback_on', 'sms_marketing_on', 'callback_on', 'wallet_on', 'counsel_on', 'helper_on', 'face_on', 'ig_comments_on'] as const;
const NUMS = ['callback_from', 'callback_to', 'callback_slot_min', 'counsel_from', 'counsel_to', 'counsel_slot_min', 'helper_daily_limit', 'face_threshold'] as const;

export async function settingsOf(orgId: string, db?: Db): Promise<P63Settings> {
  const r = await queryOne(`SELECT * FROM org_p63_settings WHERE org_id = $1`, [orgId], db);
  if (!r) return { ...DEFAULTS };
  const s: any = { ...DEFAULTS };
  for (const k of Object.keys(DEFAULTS)) if (k in r && r[k] !== undefined) s[k] = r[k];
  for (const k of BOOLS) s[k] = !!r[k];
  for (const k of NUMS) s[k] = Number(r[k]);
  s.counsel_days = String(r.counsel_days ?? '').split(',').map(Number).filter((n) => n >= 0 && n <= 6);
  return s;
}

/** Save some settings; columns not named keep their value. Only known column names are ever written. */
export async function saveSettings(orgId: string, userId: string | null, patch: Partial<Record<keyof P63Settings, unknown>>) {
  const keys = Object.keys(patch).filter((k) => k in DEFAULTS) as (keyof P63Settings)[];
  if (!keys.length) return;
  const vals = keys.map((k) => { const v = patch[k]; if (k === 'counsel_days') return (v as number[]).join(','); if ((BOOLS as readonly string[]).includes(k)) return v ? 1 : 0; return v ?? null; });
  await exec(`INSERT INTO org_p63_settings (org_id, updated_by, ${keys.join(', ')}) VALUES ($1, $2, ${keys.map((_, i) => `$${i + 3}`).join(', ')})
      ON DUPLICATE KEY UPDATE updated_by = VALUES(updated_by), ${keys.map((k) => `${k} = VALUES(${k})`).join(', ')}`, [orgId, userId, ...vals]);
}

export const orgTz = async (orgId: string, db?: Db) => String((await queryOne(`SELECT timezone FROM organizations WHERE id = $1`, [orgId], db))?.timezone ?? 'Asia/Kolkata');
/** Parts of a date in a time zone. */
export function partsIn(d: Date, tz: string) {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  return { ymd: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute), dow: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(String(p.weekday)) };
}
/** A wall-clock time in a zone as a UTC Date. */
export function zoned(ymd: string, hour: number, minute: number, tz: string): Date {
  const guess = new Date(`${ymd}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00Z`);
  const p = partsIn(guess, tz); const shown = Date.UTC(Number(p.ymd.slice(0, 4)), Number(p.ymd.slice(5, 7)) - 1, Number(p.ymd.slice(8, 10)), p.hour, p.minute);
  return new Date(guess.getTime() - (shown - guess.getTime()));
}
export const addDaysYmd = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
