import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { poolOptions } from './pool.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// src/db → ../../migrations   and   dist/db → ../../migrations
const dir = path.resolve(here, '../../migrations');

/**
 * Applies pending migrations in order. MySQL cannot roll back DDL, so a migration is
 * recorded only after it fully succeeds; keep each file small and re-runnable if it fails midway.
 */
/**
 * Every table uses utf8mb4_unicode_ci so text columns can be compared across tables. A few early migrations created tables
 * without naming a collation; on a server whose database default differs (MariaDB: utf8mb4_general_ci, MySQL 8:
 * utf8mb4_0900_ai_ci) those got the default and joins with them failed ("Illegal mix of collations"). This converts any such
 * table. Same character set, so no stored value changes; it is a no-op once everything matches.
 */
export const COLLATION = 'utf8mb4_unicode_ci';
export async function alignCollations(conn: mysql.Connection, log: (m: string) => void = console.log): Promise<string[]> {
  const [rows]: any = await conn.query(`SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'
     AND table_collation IS NOT NULL AND table_collation <> ?`, [COLLATION]);
  const fixed: string[] = [];
  if (!rows.length) return fixed;
  await conn.query('SET FOREIGN_KEY_CHECKS = 0');
  try {
    for (const { t } of rows) {
      log(`aligning collation of ${t}`);
      await conn.query(`ALTER TABLE \`${String(t).replace(/`/g, '')}\` CONVERT TO CHARACTER SET utf8mb4 COLLATE ${COLLATION}`);
      fixed.push(t);
    }
  } finally { await conn.query('SET FOREIGN_KEY_CHECKS = 1'); }
  return fixed;
}

export async function migrate(log: (m: string) => void = console.log): Promise<string[]> {
  const conn = await mysql.createConnection({ ...poolOptions(), multipleStatements: true } as any);
  const applied: string[] = [];
  try {
    const [[lock]]: any = await conn.query("SELECT GET_LOCK('robokalam_migrate', 60) AS got");
    if (lock.got !== 1) throw new Error('Could not obtain the migration lock (another migration is running).');
    await conn.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name VARCHAR(190) NOT NULL PRIMARY KEY, applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
    const [rows]: any = await conn.query('SELECT name FROM schema_migrations');
    const done = new Set(rows.map((r: any) => r.name));
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
      if (done.has(f)) continue;
      log(`applying ${f}`);
      await conn.query(fs.readFileSync(path.join(dir, f), 'utf8'));
      await conn.query('INSERT INTO schema_migrations (name) VALUES (?)', [f]);
      applied.push(f);
    }
    await alignCollations(conn, log);
  } finally {
    try { await conn.query("SELECT RELEASE_LOCK('robokalam_migrate')"); } catch { /* ignore */ }
    await conn.end();
  }
  return applied;
}
