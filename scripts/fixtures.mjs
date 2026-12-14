// بناء مطعم تجريبي كامل (منيو + موظفين). بيستخدمه سكريبت الـ seed والاختبارات.
import { hashSecret } from '../lib/passwords.mjs';
import { withPlatform, withTenant } from '../lib/db.mjs';

export async function createDemoTenant({
  slug, name, tables = 6, managerSecret, cashierPin, kitchenPin,
  colors = ['#4C1D95', '#EC4899'], tax_bps = 0, service_bps = 0, loyalty = true, pay_first = false,
}) {
  const managerHash = await hashSecret(managerSecret);
  const id = (await withPlatform((c) => c.query(
    'SELECT app.create_tenant($1,$2,$3,$4,$5,$6,$7,$8) AS id',
    [slug, name, tables, 'manager', 'المدير', managerHash, colors[0], colors[1]]))).rows[0].id;

  const [cashierHash, kitchenHash] = await Promise.all([hashSecret(cashierPin), hashSecret(kitchenPin)]);

  return withTenant(id, async (c) => {
    await c.query('UPDATE app.tenant_settings SET tax_bps = $1, service_bps = $2, loyalty_enabled = $3, pay_first = $4', [tax_bps, service_bps, loyalty, pay_first]);
    const staff = async (role, login, display, hash) => (await c.query(
      'INSERT INTO app.staff_users (tenant_id, role, display_name, login, secret_hash) VALUES ($1,$2,$3,$4,$5) RETURNING id',
      [id, role, display, login, hash])).rows[0].id;
    await staff('cashier', 'cashier', 'الكاشير', cashierHash);
    await staff('kitchen', 'kitchen', 'المطبخ', kitchenHash);

    const cat = async (n, sort, visible = true) => (await c.query(
      'INSERT INTO app.menu_categories (tenant_id, name, sort, is_visible) VALUES ($1,$2,$3,$4) RETURNING id', [id, n, sort, visible])).rows[0].id;
    const item = async (k, n, price, extra = {}) => (await c.query(
      `INSERT INTO app.menu_items (tenant_id, category_id, name, description, price_piasters, is_visible, is_available, sort)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [id, k, n, extra.desc ?? '', price, extra.visible ?? true, extra.available ?? true, extra.sort ?? 0])).rows[0].id;
    const group = async (itemId, n, min, max) => (await c.query(
      'INSERT INTO app.option_groups (tenant_id, item_id, name, min_select, max_select) VALUES ($1,$2,$3,$4,$5) RETURNING id',
      [id, itemId, n, min, max])).rows[0].id;
    const opt = async (g, n, delta, available = true) => (await c.query(
      'INSERT INTO app.options (tenant_id, group_id, name, price_delta_piasters, is_available) VALUES ($1,$2,$3,$4,$5) RETURNING id',
      [id, g, n, delta, available])).rows[0].id;

    const drinks = await cat('مشروبات ساخنة', 1);
    const food = await cat('أكل', 2);
    const hiddenCat = await cat('قسم مخفي', 3, false);

    const latte = await item(drinks, 'لاتيه', 6500, { desc: 'إسبريسو ولبن مبخّر' });
    const size = await group(latte, 'الحجم', 1, 1);
    const small = await opt(size, 'صغير', 0);
    const large = await opt(size, 'كبير', 1500);
    const extras = await group(latte, 'إضافات', 0, 2);
    const shot = await opt(extras, 'شوت إسبريسو زيادة', 1000);
    const caramel = await opt(extras, 'كراميل', 800);
    const vanilla = await opt(extras, 'فانيليا', 800, false);

    const tea = await item(drinks, 'شاي', 2500);
    const burger = await item(food, 'برجر', 15000, { desc: 'لحم بلدي ١٥٠ جرام' });
    const soldOut = await item(food, 'كنافة', 9000, { available: false });
    const hiddenItem = await item(food, 'صنف مخفي', 1000, { visible: false });
    const inHiddenCat = await item(hiddenCat, 'صنف في قسم مخفي', 1000);

    await c.query('UPDATE app.menu_items SET is_featured = true WHERE id = ANY($1)', [[latte, burger]]);
    const tableRows = (await c.query('SELECT id, label, token FROM app.dining_tables ORDER BY sort')).rows;
    return {
      id, slug, name, tables: tableRows,
      menu: { latte, size, small, large, extras, shot, caramel, vanilla, tea, burger, soldOut, hiddenItem, inHiddenCat },
    };
  });
}
