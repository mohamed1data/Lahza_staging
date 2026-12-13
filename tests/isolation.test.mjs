// اختبارات المرحلة ١: العزل بين المطاعم وسلامة البيانات.
// بتشتغل على داتابيز حقيقية (local أو staging) وبتنضف وراها.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { pgConfig, requireSafeEnv } from '../lib/pg-config.mjs';

requireSafeEnv();

const admin    = new pg.Pool({ ...pgConfig(process.env.ADMIN_DATABASE_URL, 'ADMIN_DATABASE_URL'), max: 2 });
const app      = new pg.Pool({ ...pgConfig(process.env.APP_DATABASE_URL, 'APP_DATABASE_URL'), max: 6 });
const platform = new pg.Pool({ ...pgConfig(process.env.PLATFORM_DATABASE_URL, 'PLATFORM_DATABASE_URL'), max: 2 });

const run = randomBytes(4).toString('hex');
const HASH = 'scrypt$test$not-a-real-hash';
const created = [];
let A, B; // { id, tables: [{id, token}], categoryId, itemId, staffId }

// كل شغل المطعم بيعدي من هنا: transaction + set_config محلي.
async function asTenant(tenantId, fn) {
  const c = await app.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

async function noTenant(fn) {
  const c = await app.connect();
  try { return await fn(c); } finally { c.release(); }
}

async function createTenant(tag, tables = 3) {
  const slug = `t-${run}-${tag}`;
  const { rows } = await platform.query(
    'SELECT app.create_tenant($1,$2,$3,$4,$5,$6) AS id',
    [slug, `Test ${tag}`, tables, 'manager', 'المدير', HASH]);
  created.push(rows[0].id);
  return rows[0].id;
}

async function seed(id) {
  return asTenant(id, async c => {
    const tables = (await c.query('SELECT id, token FROM app.dining_tables ORDER BY sort')).rows;
    const staffId = (await c.query('SELECT id FROM app.staff_users')).rows[0].id;
    const categoryId = (await c.query("INSERT INTO app.menu_categories(tenant_id,name) VALUES ($1,'مشروبات') RETURNING id", [id])).rows[0].id;
    const itemId = (await c.query(
      "INSERT INTO app.menu_items(tenant_id,category_id,name,price_piasters) VALUES ($1,$2,'قهوة',4500) RETURNING id",
      [id, categoryId])).rows[0].id;
    return { id, tables, staffId, categoryId, itemId };
  });
}

const code = e => e?.code;

before(async () => {
  A = await seed(await createTenant('a', 3));
  B = await seed(await createTenant('b', 5));
});

after(async () => {
  if (created.length) await admin.query('DELETE FROM app.tenants WHERE id = ANY($1)', [created]);
  await Promise.all([admin.end(), app.end(), platform.end()]);
});

// ───────────────────────── إنشاء المطعم
test('create_tenant بيعمل المطعم كامل: إعدادات واشتراك وترابيزات ومدير', async () => {
  const r = await asTenant(B.id, c => c.query(`
    SELECT (SELECT count(*) FROM app.tenant_settings)::int AS settings,
           (SELECT count(*) FROM app.dining_tables)::int AS tables,
           (SELECT count(*) FROM app.staff_users WHERE role='manager' AND must_change_secret)::int AS managers`));
  assert.deepEqual(r.rows[0], { settings: 1, tables: 5, managers: 1 });
  const s = await platform.query('SELECT setup_paid, monthly_fee_piasters FROM app.subscriptions WHERE tenant_id=$1', [B.id]);
  assert.deepEqual(s.rows[0], { setup_paid: false, monthly_fee_piasters: '40000' });
});

test('create_tenant بيرفض slug متكرر أو محجوز أو عدد ترابيزات غلط، ومابيسيبش بواقي', async () => {
  await assert.rejects(platform.query('SELECT app.create_tenant($1,$2,$3,$4,$5,$6)', [`t-${run}-a`, 'x', 2, 'manager', 'x', HASH]), e => code(e) === '23505');
  await assert.rejects(platform.query('SELECT app.create_tenant($1,$2,$3,$4,$5,$6)', ['admin', 'x', 2, 'manager', 'x', HASH]), e => code(e) === '23514');
  await assert.rejects(platform.query('SELECT app.create_tenant($1,$2,$3,$4,$5,$6)', [`t-${run}-z`, 'x', 0, 'manager', 'x', HASH]), e => code(e) === '22023');
  const n = await admin.query('SELECT count(*)::int AS n FROM app.tenants WHERE slug = $1', [`t-${run}-z`]);
  assert.equal(n.rows[0].n, 0);
});

test('رول التطبيق مايقدرش ينشئ مطعم', async () => {
  await assert.rejects(noTenant(c => c.query('SELECT app.create_tenant($1,$2,$3,$4,$5,$6)', [`t-${run}-x`, 'x', 1, 'manager', 'x', HASH])), e => code(e) === '42501');
});

// ───────────────────────── العزل
test('من غير تحديد مطعم: صفر صفوف من كل الجداول والكتابة مرفوضة', async () => {
  await noTenant(async c => {
    for (const t of ['tenants', 'tenant_settings', 'staff_users', 'dining_tables', 'menu_items', 'orders', 'receipts', 'customers']) {
      const r = await c.query(`SELECT count(*)::int AS n FROM app.${t}`);
      assert.equal(r.rows[0].n, 0, t);
    }
    await assert.rejects(c.query("INSERT INTO app.menu_categories(tenant_id,name) VALUES ($1,'x')", [A.id]), e => code(e) === '42501');
  });
});

test('مطعم A شايف داتاه بس', async () => {
  const r = await asTenant(A.id, c => c.query(`
    SELECT (SELECT count(*) FROM app.tenants)::int AS tenants,
           (SELECT count(*) FROM app.dining_tables)::int AS tables,
           (SELECT count(*) FROM app.menu_items WHERE id = $1)::int AS other_item`, [B.itemId]));
  assert.deepEqual(r.rows[0], { tenants: 1, tables: 3, other_item: 0 });
});

test('مطعم A مايقدرش يعدّل أو يمسح داتا B (صفر صفوف)', async () => {
  await asTenant(A.id, async c => {
    const u = await c.query('UPDATE app.menu_items SET price_piasters = 1 WHERE id = $1', [B.itemId]);
    const d = await c.query('DELETE FROM app.menu_items WHERE id = $1', [B.itemId]);
    assert.equal(u.rowCount, 0);
    assert.equal(d.rowCount, 0);
  });
  const price = await asTenant(B.id, c => c.query('SELECT price_piasters FROM app.menu_items WHERE id=$1', [B.itemId]));
  assert.equal(price.rows[0].price_piasters, '4500');
});

test('مطعم A مايقدرش يكتب صف باسم B، ولا ينقل صف لـ B', async () => {
  await assert.rejects(asTenant(A.id, c => c.query("INSERT INTO app.menu_categories(tenant_id,name) VALUES ($1,'x')", [B.id])), e => code(e) === '42501');
  await assert.rejects(asTenant(A.id, c => c.query('UPDATE app.menu_items SET tenant_id = $1 WHERE id = $2', [B.id, A.itemId])), e => code(e) === '42501');
});

test('مستحيل ربط صف في A بصف في B (المفاتيح المركّبة)', async () => {
  // صنف في A تحت قسم بتاع B
  await assert.rejects(asTenant(A.id, c => c.query(
    "INSERT INTO app.menu_items(tenant_id,category_id,name,price_piasters) VALUES ($1,$2,'x',100)", [A.id, B.categoryId])), e => code(e) === '23503');
  // جلسة في A على ترابيزة B
  await assert.rejects(asTenant(A.id, c => c.query(
    "INSERT INTO app.table_sessions(tenant_id,table_id,join_code) VALUES ($1,$2,'1234')", [A.id, B.tables[0].id])), e => code(e) === '23503');
});

test('السياق مابيعيشش بعد الـ transaction (مهم مع الـ pooling)', async () => {
  const c = await app.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT set_config('app.tenant_id', $1, true)", [A.id]);
    await c.query('COMMIT');
    const r = await c.query('SELECT app.current_tenant() AS t, (SELECT count(*)::int FROM app.dining_tables) AS n');
    assert.deepEqual(r.rows[0], { t: null, n: 0 });
  } finally { c.release(); }
});

test('قيمة tenant_id بايظة بتفشل مش بتفتح', async () => {
  await assert.rejects(asTenant('not-a-uuid', c => c.query('SELECT count(*) FROM app.menu_items')), e => code(e) === '22P02');
});

// ───────────────────────── تحديد المطعم من الـ QR
test('resolve_table بيرجع المطعم الصح من التوكن، والتوكن الغلط بيرجع فاضي', async () => {
  await noTenant(async c => {
    const r = await c.query('SELECT * FROM app.resolve_table($1)', [B.tables[2].token]);
    assert.deepEqual(r.rows[0], { tenant_id: B.id, table_id: B.tables[2].id, tenant_status: 'trial' });
    const none = await c.query('SELECT * FROM app.resolve_table($1)', ['AAAAAAAAAAAAAAAAAAAAAA']);
    assert.equal(none.rowCount, 0);
  });
});

test('ترابيزة متوقفة مابتتحلش', async () => {
  await asTenant(A.id, c => c.query('UPDATE app.dining_tables SET active = false WHERE id = $1', [A.tables[2].id]));
  const r = await noTenant(c => c.query('SELECT * FROM app.resolve_table($1)', [A.tables[2].token]));
  assert.equal(r.rowCount, 0);
});

test('التوكنات فريدة وطولها ٢٢', async () => {
  const all = [...A.tables, ...B.tables].map(t => t.token);
  assert.equal(new Set(all).size, all.length);
  for (const t of all) assert.match(t, /^[A-Za-z0-9_-]{22}$/);
});

// ───────────────────────── التشغيل والفلوس
test('ترقيم الفواتير مستقل لكل مطعم ومفيش تكرار تحت الضغط', async () => {
  const nums = await Promise.all(Array.from({ length: 20 }, () =>
    asTenant(A.id, c => c.query("SELECT app.next_number('receipt') AS n")).then(r => Number(r.rows[0].n))));
  assert.deepEqual([...nums].sort((x, y) => x - y), Array.from({ length: 20 }, (_, i) => i + 1));
  const b = await asTenant(B.id, c => c.query("SELECT app.next_number('receipt') AS n"));
  assert.equal(Number(b.rows[0].n), 1);
});

test('جلسة مفتوحة واحدة بس لكل ترابيزة', async () => {
  await asTenant(A.id, c => c.query("INSERT INTO app.table_sessions(tenant_id,table_id,join_code) VALUES ($1,$2,'1111')", [A.id, A.tables[0].id]));
  await assert.rejects(asTenant(A.id, c => c.query(
    "INSERT INTO app.table_sessions(tenant_id,table_id,join_code) VALUES ($1,$2,'2222')", [A.id, A.tables[0].id])), e => code(e) === '23505');
});

test('الطلب المكرر (نفس idempotency key) مابيتسجلش مرتين', async () => {
  const ins = c => c.query(
    "INSERT INTO app.orders(tenant_id,channel,guest_key,idempotency_key,subtotal_piasters) VALUES ($1,'counter',$2,'key-0001',4500)",
    [A.id, 'guest-'.padEnd(20, 'x')]);
  await asTenant(A.id, ins);
  await assert.rejects(asTenant(A.id, ins), e => code(e) === '23505');
});

test('سطر الطلب لازم إجماليه = السعر × الكمية', async () => {
  await assert.rejects(asTenant(A.id, async c => {
    const o = await c.query(
      "INSERT INTO app.orders(tenant_id,channel,guest_key,idempotency_key,subtotal_piasters) VALUES ($1,'counter',$2,'key-0002',9000) RETURNING id",
      [A.id, 'guest-'.padEnd(20, 'y')]);
    await c.query(
      "INSERT INTO app.order_items(tenant_id,order_id,menu_item_id,name_snapshot,unit_price_piasters,quantity,line_total_piasters) VALUES ($1,$2,$3,'قهوة',4500,2,8000)",
      [A.id, o.rows[0].id, A.itemId]);
  }), e => code(e) === '23514');
});

test('الفاتورة: الحساب لازم يطابق، ومفيش تعديل ولا مسح بعد الإصدار', async () => {
  const orderId = await asTenant(A.id, async c => (await c.query(
    "INSERT INTO app.orders(tenant_id,channel,guest_key,idempotency_key,subtotal_piasters) VALUES ($1,'counter',$2,'key-0003',10000) RETURNING id",
    [A.id, 'guest-'.padEnd(20, 'z')])).rows[0].id);
  const ins = (total, number) => asTenant(A.id, c => c.query(
    `INSERT INTO app.receipts(tenant_id,number,order_id,payment_method,subtotal_piasters,discount_piasters,service_piasters,tax_piasters,total_piasters,snapshot,issued_by)
     VALUES ($1,$2,$3,'cash',10000,1000,1200,1400,$4,'{}',$5) RETURNING id`, [A.id, number, orderId, total, A.staffId]));
  await assert.rejects(ins(99999, 900), e => code(e) === '23514');
  const id = (await ins(11600, 901)).rows[0].id;
  await assert.rejects(asTenant(A.id, c => c.query('UPDATE app.receipts SET total_piasters = 0 WHERE id = $1', [id])), e => code(e) === '42501');
  await assert.rejects(asTenant(A.id, c => c.query('DELETE FROM app.receipts WHERE id = $1', [id])), e => code(e) === '42501');
});

test('تعديل الصنف بيزوّد الـ version (حماية التعديل المتزامن)', async () => {
  await asTenant(A.id, async c => {
    const v1 = (await c.query('SELECT version FROM app.menu_items WHERE id=$1', [A.itemId])).rows[0].version;
    const ok = await c.query('UPDATE app.menu_items SET price_piasters = 5000 WHERE id=$1 AND version=$2', [A.itemId, v1]);
    const stale = await c.query('UPDATE app.menu_items SET price_piasters = 6000 WHERE id=$1 AND version=$2', [A.itemId, v1]);
    assert.equal(ok.rowCount, 1);
    assert.equal(stale.rowCount, 0);
  });
});

test('مسح قسم فيه أصناف مرفوض', async () => {
  await assert.rejects(asTenant(A.id, c => c.query('DELETE FROM app.menu_categories WHERE id=$1', [A.categoryId])), e => code(e) === '23503');
});

test('سعر سالب أو موبايل غلط أو لون غلط مرفوض', async () => {
  await assert.rejects(asTenant(A.id, c => c.query("UPDATE app.menu_items SET price_piasters = -1 WHERE id=$1", [A.itemId])), e => code(e) === '23514');
  await assert.rejects(asTenant(A.id, c => c.query("INSERT INTO app.customers(tenant_id,phone,nickname) VALUES ($1,'123','x')", [A.id])), e => code(e) === '23514');
  await assert.rejects(asTenant(A.id, c => c.query("UPDATE app.tenant_settings SET color_primary='red'")), e => code(e) === '23514');
});

// ───────────────────────── صلاحيات المنصة
test('التطبيق مايشوفش الاشتراكات ولا أدمنز المنصة ولا سجل الـ migrations', async () => {
  for (const t of ['subscriptions', 'platform_admins', 'schema_migrations']) {
    await assert.rejects(asTenant(A.id, c => c.query(`SELECT * FROM app.${t}`)), e => code(e) === '42501', t);
  }
});

test('رول المنصة مايقدرش يقرا داتا المطاعم (المنيو والطلبات)', async () => {
  for (const t of ['menu_items', 'orders', 'customers', 'receipts']) {
    await assert.rejects(platform.query(`SELECT * FROM app.${t}`), e => code(e) === '42501', t);
  }
});

// ───────────────────────── حارس للمستقبل
test('كل جدول في app متغطي: RLS + FORCE + policy، أو جدول منصة معروف', async () => {
  const PLATFORM = new Set(['tenants', 'subscriptions', 'platform_admins', 'schema_migrations']);
  const { rows } = await admin.query(`
    SELECT c.relname AS name, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced,
           EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='tenant_id' AND NOT a.attisdropped) AS has_tenant,
           (SELECT count(*) FROM pg_policy p WHERE p.polrelid=c.oid)::int AS policies
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='app' AND c.relkind IN ('r','p')`);
  for (const t of rows) {
    assert.ok(t.rls, `${t.name}: RLS مش شغالة`);
    if (PLATFORM.has(t.name)) continue;
    assert.ok(t.has_tenant, `${t.name}: جدول جديد من غير tenant_id ومش في قائمة المنصة`);
    assert.ok(t.forced, `${t.name}: FORCE RLS مش شغال`);
    assert.ok(t.policies >= 1, `${t.name}: مفيش policy`);
  }
});

test('مفيش أي صلاحية لـ PUBLIC أو anon أو authenticated أو service_role على app', async () => {
  const { rows } = await admin.query(`
    SELECT table_name, grantee FROM information_schema.role_table_grants
    WHERE table_schema='app' AND grantee IN ('PUBLIC','anon','authenticated','service_role')`);
  assert.deepEqual(rows, []);
});

test('مسح مطعم بيمسح كل داتاه ومابيلمسش التاني', async () => {
  const z = await seed(await createTenant('z', 2));
  await admin.query('DELETE FROM app.tenants WHERE id=$1', [z.id]);
  created.splice(created.indexOf(z.id), 1);
  const left = await asTenant(z.id, c => c.query('SELECT (SELECT count(*) FROM app.menu_items)::int AS items, (SELECT count(*) FROM app.dining_tables)::int AS tables'));
  assert.deepEqual(left.rows[0], { items: 0, tables: 0 });
  const b = await asTenant(B.id, c => c.query('SELECT count(*)::int AS n FROM app.dining_tables'));
  assert.equal(b.rows[0].n, 5);
});
