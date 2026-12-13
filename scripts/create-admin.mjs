// npm run create-admin -- mohamed   (بيطبع الباسورد مرة واحدة)
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { pgConfig } from '../lib/pg-config.mjs';
import { hashSecret } from '../lib/passwords.mjs';

const login = process.argv[2];
if (!/^[a-z0-9._-]{3,40}$/.test(login || '')) throw new Error('اكتب اسم مستخدم: npm run create-admin -- mohamed');
const password = randomBytes(15).toString('base64url');
const c = new pg.Client(pgConfig(process.env.ADMIN_DATABASE_URL, 'ADMIN_DATABASE_URL'));
await c.connect();
await c.query(`INSERT INTO app.platform_admins (login, secret_hash) VALUES ($1,$2)
  ON CONFLICT (login) DO UPDATE SET secret_hash = $2, failed_logins = 0, locked_until = NULL`, [login, await hashSecret(password)]);
await c.end();
console.log(`login: ${login}\npassword: ${password}`);
