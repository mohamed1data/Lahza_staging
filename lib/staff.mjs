// API الموظفين: /api/s/:slug/...  (مدير، كاشير، مطبخ)
import { randomInt } from 'node:crypto';
import { withTenant, withoutTenant } from './db.mjs';
import { HttpError, json, readJson, setCookie, clearCookie } from './http.mjs';
import { sign, verify } from './tokens.mjs';
import { hashSecret, verifySecret, fingerprint } from './passwords.mjs';
import { isLocked, recordFailure, clearFailures } from './ratelimit.mjs';
import { parseLines, priceLines, insertOrder, loadOrders, loadOrder, parseNote, issueReceipt } from './orders.mjs';
import { uuid, int, oneOf, idempotencyKey } from './validate.mjs';

const STAFF_TTL = 12 * 3600;
const cookiePath = (slug) => `/api/s/${slug}`;
const CASHIER = ['manager', 'cashier'];
const ALL = ['manager', 'cashier', 'kitchen'];

async function resolveSlug(slug) {
  const r = await withoutTenant((c) => c.query('SELECT * FROM app.resolve_tenant($1)', [slug]));
  const row = r.rows[0];
  if (!row) throw new HttpError(404, 'restaurant_not_found');
  if (row.tenant_status === 'suspended') throw new HttpError(403, 'restaurant_suspended');
  return row.tenant_id;
}

// كل request للموظف: التوقيع، نفس المطعم، الموظف لسه شغال، والباسورد ماتغيرش، والدور مسموح.
async function asStaff(ctx, roles, fn, { allowMustChange = false } = {}) {
  const tok = verify('staff', ctx.cookies.lz_staff);
  if (!tok) throw new HttpError(401, 'login_required');
  const tenantId = await resolveSlug(ctx.params.slug);
  if (tok.t !== tenantId) throw new HttpError(401, 'login_required');
  return withTenant(tenantId, async (c) => {
    const staff = (await c.query(
      'SELECT id, role, display_name, login, secret_hash, must_change_secret FROM app.staff_users WHERE id = $1 AND active', [tok.s])).rows[0];
    if (!staff || fingerprint(staff.secret_hash) !== tok.f) throw new HttpError(401, 'login_required');
    if (!roles.includes(staff.role)) throw new HttpError(403, 'not_allowed');
    if (staff.must_change_secret && !allowMustChange) throw new HttpError(403, 'must_change_secret');
    return fn(c, staff, tenantId);
  });
}

const staffCookie = (slug, tenantId, staff) =>
  setCookie('lz_staff', sign('staff', { t: tenantId, s: staff.id, f: fingerprint(staff.secret_hash) }, STAFF_TTL),
    { path: cookiePath(slug), maxAgeSeconds: STAFF_TTL });

const audit = (c, tenantId, staffId, action, entity, entityId, details = {}) =>
  c.query('INSERT INTO app.audit_log (tenant_id, staff_id, action, entity, entity_id, details) VALUES ($1,$2,$3,$4,$5,$6)',
    [tenantId, staffId, action, entity, entityId, details]);

function validSecret(role, s) {
  if (typeof s !== 'string') return false;
  if (role === 'manager') return s.length >= 8 && s.length <= 128;
  return /^\d{6}$/.test(s) && !/^(\d)\1{5}$/.test(s) && !['123456', '654321', '012345'].includes(s);
}

// ───────────────────────── الدخول
// POST /api/s/:slug/login {login, secret}
export async function login(ctx) {
  const body = await readJson(ctx.request);
  const loginName = typeof body.login === 'string' ? body.login.trim().toLowerCase().slice(0, 40) : '';
  const secret = typeof body.secret === 'string' ? body.secret.slice(0, 128) : '';
  const tenantId = await resolveSlug(ctx.params.slug);
  const key = `login:${loginName}`;

  const r = await withTenant(tenantId, async (c) => {
    if (await isLocked(c, key)) return { status: 429 };
    const staff = (await c.query(
      'SELECT id, role, display_name, secret_hash, must_change_secret FROM app.staff_users WHERE login = $1 AND active', [loginName])).rows[0];
    const ok = await verifySecret(secret, staff?.secret_hash);
    if (!ok) {
      await recordFailure(c, tenantId, key, 5, 15);
      return { status: 401 };
    }
    await clearFailures(c, key);
    await audit(c, tenantId, staff.id, 'staff.login', 'staff', staff.id);
    return { status: 200, staff };
  });

  if (r.status === 429) return json(429, { error: 'too_many_attempts' });
  if (r.status === 401) return json(401, { error: 'invalid_credentials' });
  const s = r.staff;
  return json(200, { role: s.role, display_name: s.display_name, must_change_secret: s.must_change_secret },
    [staffCookie(ctx.params.slug, tenantId, s)]);
}

// POST /api/s/:slug/logout
export async function logout(ctx) {
  return json(200, { ok: true }, [clearCookie('lz_staff', cookiePath(ctx.params.slug))]);
}

// GET /api/s/:slug/me
export async function me(ctx) {
  return asStaff(ctx, ALL, async (c, s) => {
    const r = (await c.query(`SELECT n.name, st.color_primary, st.color_accent, st.logo_path, st.kitchen_screen, st.counter_ordering, st.pay_first, st.tax_bps, st.service_bps
                              FROM app.tenants n JOIN app.tenant_settings st ON st.tenant_id = n.id`)).rows[0];
    return json(200, { staff: { role: s.role, display_name: s.display_name, must_change_secret: s.must_change_secret }, restaurant: r });
  }, { allowMustChange: true });
}

// POST /api/s/:slug/secret {current, next}
export async function changeSecret(ctx) {
  const body = await readJson(ctx.request);
  return asStaff(ctx, ALL, async (c, s, tenantId) => {
    if (!(await verifySecret(String(body.current ?? ''), s.secret_hash))) throw new HttpError(403, 'wrong_current_secret');
    if (!validSecret(s.role, body.next)) throw new HttpError(422, 'weak_secret', { role: s.role });
    if (body.next === body.current) throw new HttpError(422, 'same_secret');
    const hash = await hashSecret(body.next);
    await c.query('UPDATE app.staff_users SET secret_hash = $1, must_change_secret = false WHERE id = $2', [hash, s.id]);
    await audit(c, tenantId, s.id, 'staff.secret_change', 'staff', s.id);
    return json(200, { ok: true }, [staffCookie(ctx.params.slug, tenantId, { ...s, secret_hash: hash })]);
  }, { allowMustChange: true });
}

// ───────────────────────── الصالة
// GET /api/s/:slug/floor
export async function floor(ctx) {
  return asStaff(ctx, CASHIER, async (c) => {
    const tables = (await c.query(`
      SELECT t.id, t.label, s.id AS session_id, s.join_code, s.opened_at, s.failed_joins, s.code_locked,
             (SELECT count(*) FROM app.orders o WHERE o.session_id = s.id AND o.status = 'submitted') AS pending_orders,
             (SELECT coalesce(sum(o.subtotal_piasters), 0) FROM app.orders o WHERE o.session_id = s.id AND o.status <> 'cancelled'
               AND NOT EXISTS (SELECT 1 FROM app.receipts r WHERE r.order_id = o.id)) AS running_total
      FROM app.dining_tables t
      LEFT JOIN app.table_sessions s ON s.table_id = t.id AND s.status = 'open'
      WHERE t.active ORDER BY t.sort, t.label`)).rows;
    const calls = (await c.query(`
      SELECT sc.id, sc.kind, sc.created_at, t.label AS table_label
      FROM app.service_calls sc JOIN app.dining_tables t ON t.id = sc.table_id
      WHERE sc.status = 'open' ORDER BY sc.created_at`)).rows;
    return json(200, { tables, calls });
  });
}

// POST /api/s/:slug/tables/:id/open
export async function openTable(ctx) {
  const tableId = uuid(ctx.params.id, 'table_id');
  return asStaff(ctx, CASHIER, async (c, s, tenantId) => {
    const t = (await c.query('SELECT id FROM app.dining_tables WHERE id = $1 AND active', [tableId])).rows[0];
    if (!t) throw new HttpError(404, 'table_not_found');
    const code = String(randomInt(0, 10000)).padStart(4, '0');
    try {
      const r = await c.query(`INSERT INTO app.table_sessions (tenant_id, table_id, join_code, opened_by)
                               VALUES ($1,$2,$3,$4) RETURNING id, join_code, opened_at`, [tenantId, tableId, code, s.id]);
      return json(201, { session: r.rows[0] });
    } catch (e) {
      throw e.code === '23505' ? new HttpError(409, 'table_already_open') : e;
    }
  });
}

// POST /api/s/:slug/sessions/:id/new-code — كود جديد (بعد ما اتلغى أو لو اتنشر)
export async function newCode(ctx) {
  const id = uuid(ctx.params.id, 'session_id');
  return asStaff(ctx, CASHIER, async (c, s, tenantId) => {
    const code = String(randomInt(0, 10000)).padStart(4, '0');
    const r = await c.query(`UPDATE app.table_sessions SET join_code = $2, failed_joins = 0, code_locked = false
                             WHERE id = $1 AND status = 'open' RETURNING id, join_code`, [id, code]);
    if (!r.rowCount) throw new HttpError(404, 'session_not_found');
    await audit(c, tenantId, s.id, 'session.new_code', 'session', id);
    return json(200, { session: r.rows[0] });
  });
}

// GET /api/s/:slug/menu — المنيو للكاشير (طلب الكاونتر)
export async function staffMenu(ctx) {
  return asStaff(ctx, CASHIER, async (c) => {
    const items = (await c.query(`
      SELECT i.id, i.name, i.price_piasters, i.is_available, k.name AS category,
             EXISTS (SELECT 1 FROM app.option_groups g WHERE g.item_id = i.id AND g.min_select > 0) AS needs_options
      FROM app.menu_items i JOIN app.menu_categories k ON k.id = i.category_id
      WHERE i.is_visible AND k.is_visible ORDER BY k.sort, i.sort, i.name`)).rows;
    const groups = (await c.query('SELECT id, item_id, name, min_select, max_select FROM app.option_groups ORDER BY sort, name')).rows;
    const opts = (await c.query('SELECT id, group_id, name, price_delta_piasters FROM app.options WHERE is_available ORDER BY sort, name')).rows;
    return json(200, { items: items.map((i) => ({ ...i, option_groups: groups.filter((g) => g.item_id === i.id)
      .map((g) => ({ ...g, options: opts.filter((o) => o.group_id === g.id) })) })) });
  });
}

// POST /api/s/:slug/calls/:id/done
export async function callDone(ctx) {
  const id = uuid(ctx.params.id, 'call_id');
  return asStaff(ctx, CASHIER, async (c) => {
    const r = await c.query("UPDATE app.service_calls SET status = 'done', resolved_at = now() WHERE id = $1 AND status = 'open'", [id]);
    if (!r.rowCount) throw new HttpError(404, 'call_not_found');
    return json(200, { ok: true });
  });
}

// ───────────────────────── الطلبات
// GET /api/s/:slug/orders?since=ISO
// التليفون بيبعت آخر cursor؛ بنرجع اللي اتغير بعده مع تداخل ٣٠ ثانية عشان مايفوتش طلب
// اتسجل في transaction كانت لسه مفتوحة. التطبيق بيدمج بالـ id.
export async function liveOrders(ctx) {
  const sinceRaw = ctx.url.searchParams.get('since');
  const since = sinceRaw ? new Date(sinceRaw) : null;
  if (sinceRaw && Number.isNaN(since?.getTime())) throw new HttpError(422, 'invalid_field', { field: 'since' });
  return asStaff(ctx, ALL, async (c) => {
    const now = (await c.query('SELECT now() AS n')).rows[0].n;
    const orders = since
      ? await loadOrders(c, "o.updated_at > $1::timestamptz - interval '30 seconds'", [since.toISOString()])
      : await loadOrders(c, "o.status IN ('submitted','accepted','preparing','ready')", []);
    return json(200, { orders, cursor: now });
  });
}

const TRANSITIONS = {
  submitted: ['accepted', 'cancelled'],
  accepted: ['preparing', 'ready', 'served', 'cancelled'],
  preparing: ['ready', 'cancelled'],
  ready: ['served'],
};
const KITCHEN_CAN = new Set(['accepted>preparing', 'preparing>ready']);

// PATCH /api/s/:slug/orders/:id {status}
export async function updateOrder(ctx) {
  const id = uuid(ctx.params.id, 'order_id');
  const body = await readJson(ctx.request);
  const next = oneOf(body.status, 'status', ['accepted', 'preparing', 'ready', 'served', 'cancelled']);
  return asStaff(ctx, ALL, async (c, s, tenantId) => {
    const o = (await c.query('SELECT status FROM app.orders WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!o) throw new HttpError(404, 'order_not_found');
    if (!(TRANSITIONS[o.status] || []).includes(next)) throw new HttpError(409, 'invalid_transition', { from: o.status, to: next });
    if (s.role === 'kitchen' && !KITCHEN_CAN.has(`${o.status}>${next}`)) throw new HttpError(403, 'not_allowed');
    if (next === 'accepted' && (await c.query('SELECT pay_first FROM app.tenant_settings')).rows[0].pay_first) {
      throw new HttpError(409, 'payment_required');
    }
    const paid = await c.query('SELECT 1 FROM app.receipts WHERE order_id = $1', [id]);
    if (next === 'cancelled' && paid.rowCount) throw new HttpError(409, 'order_already_paid');
    await c.query('UPDATE app.orders SET status = $1 WHERE id = $2', [next, id]);
    if (next === 'cancelled') await audit(c, tenantId, s.id, 'order.cancel', 'order', id, { from: o.status });
    return json(200, { order: await loadOrder(c, id) });
  });
}

// POST /api/s/:slug/counter-orders {items, note, idempotency_key}  — طلب كاونتر/يدوي من الكاشير
export async function counterOrder(ctx) {
  const body = await readJson(ctx.request);
  const lines = parseLines(body.items);
  const note = parseNote(body.note);
  const idem = idempotencyKey(body.idempotency_key);
  return asStaff(ctx, CASHIER, async (c, s, tenantId) => {
    const priced = await priceLines(c, lines);
    const r = await insertOrder(c, {
      tenantId, channel: 'counter', guestKey: `staff:${s.id}`, idempotencyKey: idem, note, lines: priced,
      status: (await c.query('SELECT pay_first FROM app.tenant_settings')).rows[0].pay_first ? 'submitted' : 'accepted',
    });
    return json(r.duplicate ? 200 : 201, { order: await loadOrder(c, r.orderId), duplicate: r.duplicate });
  });
}

function parsePayment(body) {
  return {
    paymentMethod: oneOf(body.payment_method, 'payment_method', ['cash', 'card', 'wallet']),
    discount: body.discount_piasters === undefined ? 0 : int(body.discount_piasters, 'discount_piasters', 0, 100000000),
    customerId: body.customer_id === undefined ? undefined : uuid(body.customer_id, 'customer_id'),
  };
}

// لو أكتر من عميل مسجّل على نفس الحساب، الكاشير يختار مين ياخد الزيارة.
function pickCustomer(orders, requested) {
  const ids = [...new Set(orders.map((o) => o.customer_id).filter(Boolean))];
  if (requested !== undefined) {
    if (!ids.includes(requested)) throw new HttpError(422, 'customer_not_on_bill');
    return requested;
  }
  if (ids.length > 1) throw new HttpError(409, 'choose_customer', { customer_ids: ids });
  return ids[0] ?? null;
}

// POST /api/s/:slug/sessions/:id/close {payment_method, discount_piasters?, customer_id?}
export async function closeSession(ctx) {
  const id = uuid(ctx.params.id, 'session_id');
  const pay = parsePayment(await readJson(ctx.request));
  return asStaff(ctx, CASHIER, async (c, s, tenantId) => {
    const sess = (await c.query(`
      SELECT ts.id, ts.status, t.label FROM app.table_sessions ts JOIN app.dining_tables t ON t.id = ts.table_id
      WHERE ts.id = $1 FOR UPDATE OF ts`, [id])).rows[0];
    if (!sess) throw new HttpError(404, 'session_not_found');
    if (sess.status !== 'open') throw new HttpError(409, 'session_already_closed');

    const all = await loadOrders(c, "o.session_id = $1 AND o.status <> 'cancelled'", [id]);
    const orders = all.filter((o) => !o.paid); // اللي اتدفع مقدماً ليه فاتورته
    if (orders.some((o) => o.status === 'submitted')) throw new HttpError(409, 'pending_orders');

    let out = { receipt: null, loyalty: null };
    if (orders.length) {
      out = await issueReceipt(c, {
        tenantId, staff: s, orders, sessionId: id, paymentMethod: pay.paymentMethod, discount: pay.discount,
        customerId: pickCustomer(orders, pay.customerId), tableLabel: sess.label,
      });
    }
    await c.query("UPDATE app.table_sessions SET status = 'closed', closed_at = now() WHERE id = $1", [id]);
    await c.query("UPDATE app.service_calls SET status = 'done', resolved_at = now() WHERE session_id = $1 AND status = 'open'", [id]);
    return json(200, out);
  });
}

// POST /api/s/:slug/orders/:id/pay (وكمان counter-orders/:id/pay)
export async function payOrder(ctx) {
  const id = uuid(ctx.params.id, 'order_id');
  const pay = parsePayment(await readJson(ctx.request));
  return asStaff(ctx, CASHIER, async (c, s, tenantId) => {
    const o = (await c.query("SELECT id, channel, status FROM app.orders WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!o) throw new HttpError(404, 'order_not_found');
    if (o.channel === 'table' && !(await c.query('SELECT pay_first FROM app.tenant_settings')).rows[0].pay_first) {
      throw new HttpError(409, 'pay_on_close');
    }
    if (o.status === 'cancelled') throw new HttpError(409, 'order_cancelled');
    if ((await c.query('SELECT 1 FROM app.receipts WHERE order_id = $1', [id])).rowCount) throw new HttpError(409, 'order_already_paid');
    const orders = await loadOrders(c, 'o.id = $1', [id]);
    const out = await issueReceipt(c, {
      tenantId, staff: s, orders, orderId: id, paymentMethod: pay.paymentMethod, discount: pay.discount,
      customerId: pickCustomer(orders, pay.customerId), tableLabel: orders[0].table_label,
    });
    await c.query("UPDATE app.orders SET status = 'accepted' WHERE id = $1 AND status = 'submitted'", [id]);
    return json(200, out);
  });
}

