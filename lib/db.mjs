// الاتصال بالداتابيز. كل شغل المطعم بيعدي من withTenant: transaction + تحديد المطعم.
import pg from 'pg';
import { pgConfig } from './pg-config.mjs';

pg.types.setTypeParser(20, (v) => Number(v)); // bigint → number (القروش أقل بكتير من الحد الآمن)

let appPool, platformPool;
const max = () => Number(process.env.PG_POOL_MAX || 3);

const appDb = () => (appPool ??= new pg.Pool({ ...pgConfig(process.env.APP_DATABASE_URL, 'APP_DATABASE_URL'), max: max() }));
const platformDb = () => (platformPool ??= new pg.Pool({ ...pgConfig(process.env.PLATFORM_DATABASE_URL, 'PLATFORM_DATABASE_URL'), max: max() }));

async function tx(pool, fn, tenantId) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    if (tenantId) await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export const withTenant = (tenantId, fn) => {
  if (!tenantId) throw new Error('withTenant: tenantId مطلوب');
  return tx(appDb(), fn, tenantId);
};
// من غير مطعم: لدوال التحويل (resolve_table / resolve_tenant) بس.
export const withoutTenant = (fn) => tx(appDb(), fn, null);
export const withPlatform = (fn) => tx(platformDb(), fn, null);

export async function closeDb() {
  await Promise.all([appPool?.end(), platformPool?.end()]);
  appPool = platformPool = undefined;
}
