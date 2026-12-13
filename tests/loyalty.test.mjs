// اختبارات الولاء: زيارة واحدة في يوم العمل، مهما اتغيرت الترابيزة أو الفواتير.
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
const created = [];
const code = e => e?.code;
let T, OTHER;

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
  } finally { c.release(); }
}

async function setupTenant(tag) {
  const { rows } = await platform.query('SELECT app.create_tenant($1,$2,$3,$4,$5,$6) AS id',
    [`t-${run}-${tag}`, `Loyalty ${tag}`, 3, 'manager', 'المدير', 'scrypt$test$x']);
  const id = rows[0].id;
  created.push(id);
  return asTenant(id, async c => {
    await c.query('UPDATE app.tenant_settings SET loyalty_enabled = true, loyalty_visits = 3, counter_ordering = true');
    const tables = (await c.query('SELECT id FROM app.dining_tables ORDER BY sort')).rows.map(r => r.id);
    const staff = (await c.query('SELECT id FROM app.staff_users')).rows[0].id;
    const customer = async phone => (await c.query(
      "INSERT INTO app.customers(tenant_id,phone,nickname) VALUES ($1,$2,'زبون') RETURNING id", [id, phone])).rows[0].id;
    return { id, tables, staff, c1: await customer('01012345678'), c2: await customer('01112345678') };
  });
}

let seq = 0;
// فاتورة كاملة: جلسة ترابيزة (أو طلب كاونتر) → فاتورة بوقت محدد → تسجيل الزيارة
async function payAndVisit(t, { at, customer, table = 0, counter = false }) {
  return asTenant(t.id, async c => {
    seq++;
    let sessionId = null, orderId = null;
    if (!counter) {
      sessionId = (await c.query("INSERT INTO app.table_sessions(tenant_id,table_id,join_code) VALUES ($1,$2,'1234') RETURNING id",
        [t.id, t.tables[table]])).rows[0].id;
    } else {
      orderId = (await c.query(
        "INSERT INTO app.orders(tenant_id,channel,customer_id,guest_key,idempotency_key,subtotal_piasters) VALUES ($1,'counter',$2,$3,$4,5000) RETURNING id",
        [t.id, customer, 'guest-key-'.padEnd(20, 'g'), `idem-${run}-${seq}`])).rows[0].id;
    }
    const number = (await c.query("SELECT app.next_number('receipt') AS n")).rows[0].n;
    const receiptId = (await c.query(
      `INSERT INTO app.receipts(tenant_id,number,session_id,order_id,customer_id,payment_method,subtotal_piasters,total_piasters,snapshot,issued_by,issued_at)
       VALUES ($1,$2,$3,$4,$5,'cash',5000,5000,'{}',$6,$7) RETURNING id`,
      [t.id, number, sessionId, orderId, customer, t.staff, at])).rows[0].id;
    if (sessionId) await c.query("UPDATE app.table_sessions SET status='closed', closed_at=now() WHERE id=$1", [sessionId]);
    const v = (await c.query('SELECT * FROM app.record_visit($1)', [receiptId])).rows[0] ?? null;
    return { receiptId, v };
  });
}

before(async () => {
  T = await setupTenant('l');
  OTHER = await setupTenant('o');
});

after(async () => {
  if (created.length) await admin.query('DELETE FROM app.tenants WHERE id = ANY($1)', [created]);
  await Promise.all([admin.end(), app.end(), platform.end()]);
});

// التواريخ في يناير (القاهرة +02:00، مفيش توقيت صيفي)
let rewardId, lastReceiptC1, receiptC2;

test('أول فاتورة في اليوم = زيارة', async () => {
  const { v } = await payAndVisit(T, { at: '2027-01-10 20:00+02', customer: T.c1, table: 0 });
  assert.equal(v.counted, true);
  assert.equal(v.visits_in_cycle, 1);
  assert.equal(v.visits_required, 3);
});

test('نفس اليوم على ترابيزة تانية وفاتورة تانية = مفيش زيارة جديدة', async () => {
  const { v } = await payAndVisit(T, { at: '2027-01-10 22:30+02', customer: T.c1, table: 1 });
  assert.equal(v.counted, false);
  assert.equal(v.visits_in_cycle, 1);
});

test('بعد نص الليل وقبل ٦ الصبح = لسه نفس اليوم', async () => {
  const { v } = await payAndVisit(T, { at: '2027-01-11 01:30+02', customer: T.c1, table: 2 });
  assert.equal(v.counted, false);
});

test('اليوم اللي بعده (طلب كاونتر) = زيارة تانية', async () => {
  const { v } = await payAndVisit(T, { at: '2027-01-11 10:00+02', customer: T.c1, counter: true });
  assert.equal(v.counted, true);
  assert.equal(v.visits_in_cycle, 2);
});

test('الزيارة التالتة = هدية، والعداد يبدأ من الأول', async () => {
  const { v, receiptId } = await payAndVisit(T, { at: '2027-01-12 13:00+02', customer: T.c1 });
  assert.equal(v.counted, true);
  assert.ok(v.reward_id);
  assert.equal(v.visits_in_cycle, 0);
  rewardId = v.reward_id;
  lastReceiptC1 = receiptId;
});

test('نفس يوم الهدية مرة تانية = مفيش هدية تانية', async () => {
  const { v } = await payAndVisit(T, { at: '2027-01-12 18:00+02', customer: T.c1, table: 1 });
  assert.equal(v.counted, false);
  assert.equal(v.reward_id, null);
});

test('اليوم الرابع = أول زيارة في الدورة الجديدة', async () => {
  const { v } = await payAndVisit(T, { at: '2027-01-13 12:00+02', customer: T.c1 });
  assert.equal(v.visits_in_cycle, 1);
  assert.equal(v.reward_id, null);
});

test('الهدية: تتصرف مرة واحدة، ولصاحبها بس', async () => {
  receiptC2 = (await payAndVisit(T, { at: '2027-01-13 12:30+02', customer: T.c2, table: 1 })).receiptId;
  const redeem = r => asTenant(T.id, c => c.query('SELECT app.redeem_reward($1,$2) AS ok', [rewardId, r])).then(x => x.rows[0].ok);
  assert.equal(await redeem(receiptC2), false, 'عميل تاني');
  assert.equal(await redeem(lastReceiptC1), true);
  assert.equal(await redeem(lastReceiptC1), false, 'مرة تانية');
});

test('فاتورتين لنفس العميل في نفس اللحظة = زيارة واحدة بس', async () => {
  const both = await Promise.all([
    payAndVisit(T, { at: '2027-01-20 12:00+02', customer: T.c2, table: 0 }),
    payAndVisit(T, { at: '2027-01-20 12:00+02', customer: T.c2, table: 2 }),
  ]);
  assert.equal(both.filter(x => x.v.counted).length, 1);
});

test('فاتورة من غير عميل مسجّل = مفيش حاجة', async () => {
  const { v } = await payAndVisit(T, { at: '2027-01-21 12:00+02', customer: null });
  assert.equal(v, null);
});

test('الولاء مقفول = مفيش زيارات', async () => {
  await asTenant(T.id, c => c.query('UPDATE app.tenant_settings SET loyalty_enabled = false'));
  const { v } = await payAndVisit(T, { at: '2027-01-22 12:00+02', customer: T.c1 });
  assert.equal(v, null);
  await asTenant(T.id, c => c.query('UPDATE app.tenant_settings SET loyalty_enabled = true'));
});

test('التطبيق مايقدرش يكتب زيارة أو هدية بإيده', async () => {
  await assert.rejects(asTenant(T.id, c => c.query(
    "INSERT INTO app.loyalty_visits(tenant_id,customer_id,business_day,receipt_id) VALUES ($1,$2,'2027-02-01',$3)",
    [T.id, T.c1, lastReceiptC1])), e => code(e) === '42501');
  await assert.rejects(asTenant(T.id, c => c.query(
    'INSERT INTO app.loyalty_rewards(tenant_id,customer_id) VALUES ($1,$2)', [T.id, T.c1])), e => code(e) === '42501');
});

test('مطعم تاني مايقدرش يسجّل زيارة على فاتورة مش بتاعته ولا يصرف هديته', async () => {
  await assert.rejects(asTenant(OTHER.id, c => c.query('SELECT * FROM app.record_visit($1)', [lastReceiptC1])), e => code(e) === 'P0002');
  const ok = await asTenant(OTHER.id, c => c.query('SELECT app.redeem_reward($1,$2) AS ok', [rewardId, lastReceiptC1]));
  assert.equal(ok.rows[0].ok, false);
  const seen = await asTenant(OTHER.id, c => c.query('SELECT count(*)::int AS n FROM app.loyalty_visits'));
  assert.equal(seen.rows[0].n, 0);
});
