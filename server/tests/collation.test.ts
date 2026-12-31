import mysql from 'mysql2/promise';
import { afterAll, describe, expect, it } from 'vitest';
import { alignCollations, COLLATION } from '../src/db/migrate.js';
import { poolOptions } from '../src/db/pool.js';
import { buildWorld } from './helpers.js';

/** Tables made on a server whose default collation differs are converted, so joins across tables keep working. */
describe('collation alignment after migrations', () => {
  let conn: mysql.Connection;
  afterAll(async () => { await conn.query('DROP TABLE IF EXISTS zz_collation_probe'); await conn.end(); });
  it('converts a table with another collation, keeps its rows, and is a no-op afterwards', async () => {
    await buildWorld();   // applies the migrations to the fresh test database
    conn = await mysql.createConnection(poolOptions() as any);
    await conn.query('DROP TABLE IF EXISTS zz_collation_probe');
    await conn.query(`CREATE TABLE zz_collation_probe (id CHAR(36) PRIMARY KEY, name VARCHAR(50)) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`);
    await conn.query(`INSERT INTO zz_collation_probe VALUES ('a', 'Priyā Menon ✓')`);
    const fixed = await alignCollations(conn, () => {});
    expect(fixed).toContain('zz_collation_probe');
    const [[t]]: any = await conn.query(`SELECT table_collation AS c FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'zz_collation_probe'`);
    expect(t.c).toBe(COLLATION);
    const [[col]]: any = await conn.query(`SELECT collation_name AS c FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'zz_collation_probe' AND column_name = 'name'`);
    expect(col.c).toBe(COLLATION);
    const [[row]]: any = await conn.query(`SELECT name FROM zz_collation_probe WHERE id = 'a'`); expect(row.name).toBe('Priyā Menon ✓');
    // joins with a unicode_ci table now work
    await conn.query(`SELECT p.name FROM zz_collation_probe p JOIN users u ON u.email = p.name`);
    expect(await alignCollations(conn, () => {})).toEqual([]);
  });
});
