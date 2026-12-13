-- 0002 — الجداول
-- قواعد ثابتة في الملف ده:
--   • كل جدول تابع لمطعم فيه tenant_id، ومفتاح (tenant_id, id) فريد.
--   • أي ربط بين جدولين بيكون بالمفتاح المركّب (tenant_id, x_id)، فمستحيل صف في
--     مطعم يشاور على صف في مطعم تاني حتى لو الكود غلط.
--   • الفلوس كلها بالقرش (bigint). مفيش كسور.
--   • الأوقات timestamptz.

------------------------------------------------------------
-- المنصة
------------------------------------------------------------
CREATE TABLE app.tenants (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug        text NOT NULL UNIQUE
              CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$')
              CHECK (slug NOT IN ('admin','api','app','platform','t','static','assets','login','www','lahza','staff','manager','cashier','kitchen')),
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  status      text NOT NULL DEFAULT 'trial' CHECK (status IN ('trial','active','suspended')),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.platform_admins (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  login        text NOT NULL UNIQUE CHECK (login ~ '^[a-z0-9._-]{3,40}$'),
  secret_hash  text NOT NULL CHECK (secret_hash LIKE 'scrypt$%'),
  active       boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- متابعة يدوية للدفع (مفيش دفع أونلاين).
CREATE TABLE app.subscriptions (
  tenant_id             uuid PRIMARY KEY REFERENCES app.tenants(id) ON DELETE CASCADE,
  setup_fee_piasters    bigint NOT NULL DEFAULT 200000 CHECK (setup_fee_piasters >= 0),
  setup_paid            boolean NOT NULL DEFAULT false,
  monthly_fee_piasters  bigint NOT NULL DEFAULT 40000 CHECK (monthly_fee_piasters >= 0),
  paid_until            date,
  notes                 text NOT NULL DEFAULT '' CHECK (length(notes) <= 1000),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

------------------------------------------------------------
-- إعدادات المطعم
------------------------------------------------------------
CREATE TABLE app.tenant_settings (
  tenant_id        uuid PRIMARY KEY REFERENCES app.tenants(id) ON DELETE CASCADE,
  logo_path        text CHECK (logo_path IS NULL OR length(logo_path) <= 300),
  color_primary    text NOT NULL DEFAULT '#1F2937' CHECK (color_primary ~ '^#[0-9A-Fa-f]{6}$'),
  color_accent     text NOT NULL DEFAULT '#F59E0B' CHECK (color_accent  ~ '^#[0-9A-Fa-f]{6}$'),
  -- basis points: 1400 = 14%
  tax_bps          int NOT NULL DEFAULT 0 CHECK (tax_bps BETWEEN 0 AND 3000),
  service_bps      int NOT NULL DEFAULT 0 CHECK (service_bps BETWEEN 0 AND 3000),
  loyalty_enabled  boolean NOT NULL DEFAULT false,
  loyalty_visits   int NOT NULL DEFAULT 3 CHECK (loyalty_visits BETWEEN 1 AND 50),
  table_ordering   boolean NOT NULL DEFAULT true,
  counter_ordering boolean NOT NULL DEFAULT false,  -- self-service: الدفع عند الكاونتر
  kitchen_screen   boolean NOT NULL DEFAULT false,
  instagram_url    text CHECK (instagram_url IS NULL OR instagram_url ~ '^https://'),
  facebook_url     text CHECK (facebook_url  IS NULL OR facebook_url  ~ '^https://'),
  tiktok_url       text CHECK (tiktok_url    IS NULL OR tiktok_url    ~ '^https://'),
  maps_url         text CHECK (maps_url      IS NULL OR maps_url      ~ '^https://'),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (table_ordering OR counter_ordering)
);

CREATE TABLE app.staff_users (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES app.tenants(id) ON DELETE CASCADE,
  role               text NOT NULL CHECK (role IN ('manager','cashier','kitchen')),
  display_name       text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 60),
  login              text NOT NULL CHECK (login ~ '^[a-z0-9._-]{3,40}$'),
  secret_hash        text NOT NULL CHECK (secret_hash LIKE 'scrypt$%'),
  must_change_secret boolean NOT NULL DEFAULT false,
  active             boolean NOT NULL DEFAULT true,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, login)
);

CREATE TABLE app.dining_tables (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES app.tenants(id) ON DELETE CASCADE,
  label      text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 20),
  token      text NOT NULL UNIQUE DEFAULT app.new_token() CHECK (token ~ '^[A-Za-z0-9_-]{22}$'),
  active     boolean NOT NULL DEFAULT true,
  sort       int NOT NULL DEFAULT 0,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, label)
);

------------------------------------------------------------
-- المنيو
------------------------------------------------------------
CREATE TABLE app.menu_categories (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES app.tenants(id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  sort        int NOT NULL DEFAULT 0,
  is_visible  boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, id)
);

CREATE TABLE app.menu_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES app.tenants(id) ON DELETE CASCADE,
  category_id     uuid NOT NULL,
  name            text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  description     text NOT NULL DEFAULT '' CHECK (length(description) <= 300),
  price_piasters  bigint NOT NULL CHECK (price_piasters BETWEEN 0 AND 100000000),
  image_path      text CHECK (image_path IS NULL OR length(image_path) <= 300),
  is_visible      boolean NOT NULL DEFAULT true,   -- مخفي من المنيو خالص
  is_available    boolean NOT NULL DEFAULT true,   -- "خلص النهارده"
  sort            int NOT NULL DEFAULT 0,
  version         int NOT NULL DEFAULT 1,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- مسح قسم فيه أصناف مرفوض (NO ACTION)
  FOREIGN KEY (tenant_id, category_id) REFERENCES app.menu_categories(tenant_id, id)
);
CREATE INDEX menu_items_category ON app.menu_items (tenant_id, category_id, sort);

CREATE TABLE app.option_groups (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES app.tenants(id) ON DELETE CASCADE,
  item_id     uuid NOT NULL,
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  min_select  int NOT NULL DEFAULT 0 CHECK (min_select >= 0),
  max_select  int NOT NULL DEFAULT 1 CHECK (max_select >= 1),
  sort        int NOT NULL DEFAULT 0,
  UNIQUE (tenant_id, id),
  CHECK (max_select >= min_select),
  FOREIGN KEY (tenant_id, item_id) REFERENCES app.menu_items(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE app.options (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES app.tenants(id) ON DELETE CASCADE,
  group_id              uuid NOT NULL,
  name                  text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  price_delta_piasters  bigint NOT NULL DEFAULT 0 CHECK (price_delta_piasters BETWEEN 0 AND 100000000),
  is_available          boolean NOT NULL DEFAULT true,
  sort                  int NOT NULL DEFAULT 0,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, group_id) REFERENCES app.option_groups(tenant_id, id) ON DELETE CASCADE
);

------------------------------------------------------------
-- العملاء
------------------------------------------------------------
CREATE TABLE app.customers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES app.tenants(id) ON DELETE CASCADE,
  phone           text NOT NULL CHECK (phone ~ '^01[0125][0-9]{8}$'),
  nickname        text NOT NULL CHECK (length(btrim(nickname)) BETWEEN 1 AND 40),
  accepts_offers  boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, phone)
);

------------------------------------------------------------
-- التشغيل
------------------------------------------------------------
CREATE TABLE app.table_sessions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES app.tenants(id) ON DELETE CASCADE,
  table_id    uuid NOT NULL,
  join_code   text NOT NULL CHECK (join_code ~ '^[0-9]{4}$'),
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  opened_by   uuid,
  opened_at   timestamptz NOT NULL DEFAULT now(),
  closed_at   timestamptz,
  UNIQUE (tenant_id, id),
  CHECK ((status = 'closed') = (closed_at IS NOT NULL)),
  FOREIGN KEY (tenant_id, table_id)  REFERENCES app.dining_tables(tenant_id, id),
  FOREIGN KEY (tenant_id, opened_by) REFERENCES app.staff_users(tenant_id, id)
);
-- ترابيزة واحدة = جلسة مفتوحة واحدة بس
CREATE UNIQUE INDEX table_sessions_one_open ON app.table_sessions (tenant_id, table_id) WHERE status = 'open';

CREATE TABLE app.orders (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES app.tenants(id) ON DELETE CASCADE,
  channel            text NOT NULL CHECK (channel IN ('table','counter')),
  session_id         uuid,
  customer_id        uuid,
  guest_key          text NOT NULL CHECK (length(guest_key) BETWEEN 16 AND 64),
  idempotency_key    text NOT NULL CHECK (length(idempotency_key) BETWEEN 8 AND 64),
  status             text NOT NULL DEFAULT 'submitted'
                     CHECK (status IN ('submitted','accepted','preparing','ready','served','cancelled')),
  note               text NOT NULL DEFAULT '' CHECK (length(note) <= 300),
  subtotal_piasters  bigint NOT NULL CHECK (subtotal_piasters >= 0),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- نفس الطلب لو اتبعت مرتين (نت ضعيف + دوسة تانية) مايتسجلش مرتين
  UNIQUE (tenant_id, guest_key, idempotency_key),
  CHECK ((channel = 'table') = (session_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, session_id)  REFERENCES app.table_sessions(tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES app.customers(tenant_id, id)
);
CREATE INDEX orders_session ON app.orders (tenant_id, session_id);
CREATE INDEX orders_live    ON app.orders (tenant_id, status, created_at);

CREATE TABLE app.order_items (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL REFERENCES app.tenants(id) ON DELETE CASCADE,
  order_id              uuid NOT NULL,
  menu_item_id          uuid,
  -- الاسم والسعر وقت الطلب: لو المدير غيّر السعر بكره، الفاتورة القديمة ماتتغيرش
  name_snapshot         text NOT NULL CHECK (length(btrim(name_snapshot)) BETWEEN 1 AND 80),
  unit_price_piasters   bigint NOT NULL CHECK (unit_price_piasters >= 0),  -- شامل الإضافات
  quantity              int NOT NULL CHECK (quantity BETWEEN 1 AND 99),
  options_snapshot      jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(options_snapshot) = 'array'),
  line_total_piasters   bigint NOT NULL,
  UNIQUE (tenant_id, id),
  CHECK (line_total_piasters = unit_price_piasters * quantity),
  FOREIGN KEY (tenant_id, order_id)     REFERENCES app.orders(tenant_id, id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, menu_item_id) REFERENCES app.menu_items(tenant_id, id) ON DELETE SET NULL (menu_item_id)
);
CREATE INDEX order_items_order ON app.order_items (tenant_id, order_id);

CREATE TABLE app.service_calls (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES app.tenants(id) ON DELETE CASCADE,
  table_id     uuid NOT NULL,
  session_id   uuid,
  kind         text NOT NULL CHECK (kind IN ('call_waiter','request_bill')),
  status       text NOT NULL DEFAULT 'open' CHECK (status IN ('open','done')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  resolved_at  timestamptz,
  UNIQUE (tenant_id, id),
  CHECK ((status = 'done') = (resolved_at IS NOT NULL)),
  FOREIGN KEY (tenant_id, table_id)   REFERENCES app.dining_tables(tenant_id, id),
  FOREIGN KEY (tenant_id, session_id) REFERENCES app.table_sessions(tenant_id, id)
);
-- نداء مفتوح واحد من كل نوع لكل ترابيزة (مفيش سبام)
CREATE UNIQUE INDEX service_calls_one_open ON app.service_calls (tenant_id, table_id, kind) WHERE status = 'open';

-- عدّادات لكل مطعم (رقم الفاتورة بيبدأ من ١ عند كل مطعم)
CREATE TABLE app.tenant_counters (
  tenant_id  uuid NOT NULL REFERENCES app.tenants(id) ON DELETE CASCADE,
  name       text NOT NULL CHECK (name ~ '^[a-z_]{1,30}$'),
  value      bigint NOT NULL CHECK (value >= 1),
  PRIMARY KEY (tenant_id, name)
);

-- الفاتورة: مفيش UPDATE ولا DELETE من التطبيق (شوف 0003). اللي اتطبع ثابت.
CREATE TABLE app.receipts (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES app.tenants(id) ON DELETE CASCADE,
  number             bigint NOT NULL CHECK (number >= 1),
  session_id         uuid,   -- فاتورة ترابيزة
  order_id           uuid,   -- فاتورة كاونتر
  payment_method     text NOT NULL CHECK (payment_method IN ('cash','card','wallet')),
  subtotal_piasters  bigint NOT NULL CHECK (subtotal_piasters >= 0),
  discount_piasters  bigint NOT NULL DEFAULT 0 CHECK (discount_piasters >= 0),
  service_piasters   bigint NOT NULL DEFAULT 0 CHECK (service_piasters >= 0),
  tax_piasters       bigint NOT NULL DEFAULT 0 CHECK (tax_piasters >= 0),
  total_piasters     bigint NOT NULL CHECK (total_piasters >= 0),
  snapshot           jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  issued_by          uuid NOT NULL,
  issued_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, number),
  UNIQUE (tenant_id, session_id),
  UNIQUE (tenant_id, order_id),
  CHECK (num_nonnulls(session_id, order_id) = 1),
  CHECK (discount_piasters <= subtotal_piasters),
  CHECK (total_piasters = subtotal_piasters - discount_piasters + service_piasters + tax_piasters),
  FOREIGN KEY (tenant_id, session_id) REFERENCES app.table_sessions(tenant_id, id),
  FOREIGN KEY (tenant_id, order_id)   REFERENCES app.orders(tenant_id, id),
  FOREIGN KEY (tenant_id, issued_by)  REFERENCES app.staff_users(tenant_id, id)
);
CREATE INDEX receipts_issued ON app.receipts (tenant_id, issued_at);

------------------------------------------------------------
-- أمان ومتابعة
------------------------------------------------------------
CREATE TABLE app.login_attempts (
  tenant_id     uuid NOT NULL REFERENCES app.tenants(id) ON DELETE CASCADE,
  key_hash      text NOT NULL CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  attempts      int NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  locked_until  timestamptz,
  PRIMARY KEY (tenant_id, key_hash)
);

CREATE TABLE app.audit_log (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id  uuid NOT NULL REFERENCES app.tenants(id) ON DELETE CASCADE,
  staff_id   uuid,
  action     text NOT NULL CHECK (length(action) BETWEEN 1 AND 60),
  entity     text NOT NULL CHECK (length(entity) BETWEEN 1 AND 60),
  entity_id  uuid,
  details    jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(details) = 'object'),
  at         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, staff_id) REFERENCES app.staff_users(tenant_id, id)
);
CREATE INDEX audit_log_at ON app.audit_log (tenant_id, at DESC);

------------------------------------------------------------
-- triggers
------------------------------------------------------------
CREATE TRIGGER touch BEFORE UPDATE ON app.tenant_settings FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER touch BEFORE UPDATE ON app.subscriptions   FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER touch BEFORE UPDATE ON app.orders          FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();
CREATE TRIGGER bump  BEFORE UPDATE ON app.menu_items      FOR EACH ROW EXECUTE FUNCTION app.bump_version();
