// لوحة المنصة (/api/p): صاحب النظام بس.
import { randomBytes, randomInt } from 'node:crypto';
import { withPlatform, withTenant } from './db.mjs';
import { HttpError, json, readJson, setCookie } from './http.mjs';
import { sign, verify } from './tokens.mjs';
import { hashSecret, verifySecret, fingerprint } from './passwords.mjs';
import { text, int } from './validate.mjs';

const TTL = 8 * 3600;

export async function login(ctx) {
  const body = await readJson(ctx.request);
  const name = String(body.login ?? '').trim().toLowerCase().slice(0, 40);
  const secret = String(body.secret ?? '').slice(0, 128);
  const r = await withPlatform(async (c) => {
    const a = (await c.query('SELECT id, secret_hash, locked_until > now() AS locked FROM app.platform_admins WHERE login = $1 AND active FOR UPDATE', [name])).rows[0];
    if (a?.locked) return { status: 429 };
    if (!(await verifySecret(secret, a?.secret_hash))) {
      if (a) await c.query(`UPDATE app.platform_admins SET
        locked_until = CASE WHEN failed_logins >= 4 THEN now() + interval '15 minutes' ELSE locked_until END,
        failed_logins = CASE WHEN failed_logins >= 4 THEN 0 ELSE failed_logins + 1 END WHERE id = $1`, [a.id]);
      return { status: 401 };
    }
    await c.query('UPDATE app.platform_admins SET failed_logins = 0, locked_until = NULL WHERE id = $1', [a.id]);
    return { status: 200, a };
  });
  if (r.status !== 200) return json(r.status, { error: r.status === 429 ? 'too_many_attempts' : 'invalid_credentials' });
  const cookie = sign('platform', { a: r.a.id, f: fingerprint(r.a.secret_hash) }, TTL);
  return json(200, { ok: true }, [setCookie('lz_admin', cookie, { path: '/api/p', maxAgeSeconds: TTL })]);
}

async function requireAdmin(ctx) {
  const t = verify('platform', ctx.cookies.lz_admin);
  const a = t && (await withPlatform((c) => c.query('SELECT secret_hash FROM app.platform_admins WHERE id = $1 AND active', [t.a]))).rows[0];
  if (!a || fingerprint(a.secret_hash) !== t.f) throw new HttpError(401, 'login_required');
}

export async function listTenants(ctx) {
  await requireAdmin(ctx);
  const r = await withPlatform((c) => c.query('SELECT slug, name, status, created_at FROM app.tenants ORDER BY created_at DESC LIMIT 500'));
  return json(200, { tenants: r.rows });
}

export async function createTenant(ctx) {
  const body = await readJson(ctx.request);
  await requireAdmin(ctx);
  const slug = text(body.slug, 'slug', 3, 40).toLowerCase();
  const name = text(body.name, 'name', 1, 80);
  const tables = int(body.tables, 'tables', 1, 200);
  const managerPassword = randomBytes(9).toString('base64url');
  const pin = () => String(randomInt(100000, 1000000));
  const pins = { cashier: pin(), kitchen: pin() };
  const await_hash = await hashSecret(managerPassword);
  const id = (await withPlatform((c) => c.query('SELECT app.create_tenant($1,$2,$3,$4,$5,$6) AS id',
    [slug, name, tables, 'manager', 'المدير', await_hash]))).rows[0].id;
  const rows = await withTenant(id, async (c) => {
    for (const [role, label] of [['cashier', 'الكاشير'], ['kitchen', 'المطبخ']]) {
      await c.query('INSERT INTO app.staff_users (tenant_id, role, display_name, login, secret_hash, must_change_secret) VALUES ($1,$2,$3,$2,$4,true)',
        [id, role, label, await hashSecret(pins[role])]);
    }
    return (await c.query('SELECT label, token FROM app.dining_tables ORDER BY sort')).rows;
  });
  return json(201, { slug, manager_password: managerPassword, cashier_pin: pins.cashier, kitchen_pin: pins.kitchen, tables: rows });
}
