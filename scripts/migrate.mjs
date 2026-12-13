// تطبيق ملفات db/migrations بالترتيب. كل ملف في transaction لوحده.
// الملف اللي اتطبق قبل كده لو اتعدّل → يرفض (التعديل يبقى في ملف جديد).
import pg from 'pg';
import { readdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pgConfig } from '../lib/pg-config.mjs';

const dir = new URL('../db/migrations/', import.meta.url);
const client = new pg.Client(pgConfig(process.env.ADMIN_DATABASE_URL, 'ADMIN_DATABASE_URL'));
await client.connect();
await client.query('SELECT pg_advisory_lock(7124001)');
try {
  await client.query(`
    CREATE SCHEMA IF NOT EXISTS app;
    CREATE TABLE IF NOT EXISTS app.schema_migrations (
      name text PRIMARY KEY,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    );`);
  const applied = new Map((await client.query('SELECT name, checksum FROM app.schema_migrations')).rows.map(r => [r.name, r.checksum]));
  const files = (await readdir(dir)).filter(f => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).sort();
  let count = 0;
  for (const f of files) {
    const sql = await readFile(new URL(f, dir), 'utf8');
    const sum = createHash('sha256').update(sql).digest('hex');
    if (applied.has(f)) {
      if (applied.get(f) !== sum) throw new Error(`${f} اتعدّل بعد ما اتطبق. أي تغيير لازم يبقى في migration جديد.`);
      continue;
    }
    await client.query('BEGIN');
    try {
      await client.query(sql);
      await client.query('INSERT INTO app.schema_migrations(name, checksum) VALUES ($1, $2)', [f, sum]);
      await client.query('COMMIT');
      console.log('✓', f);
      count++;
    } catch (e) {
      await client.query('ROLLBACK');
      throw new Error(`${f} فشل: ${e.message}`);
    }
  }
  console.log(count ? `اتطبق ${count} migration.` : 'مفيش جديد، الداتابيز محدّثة.');
} finally {
  await client.query('SELECT pg_advisory_unlock(7124001)').catch(() => {});
  await client.end();
}
