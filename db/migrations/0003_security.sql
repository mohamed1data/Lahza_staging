-- 0003 — العزل: RLS، الصلاحيات، والدوال الآمنة

------------------------------------------------------------
-- ١) RLS على كل جداول المطاعم (ENABLE + FORCE + policy واحدة)
-- FORCE يعني حتى صاحب الجدول نفسه بيتطبق عليه العزل.
------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'tenant_settings','staff_users','dining_tables',
    'menu_categories','menu_items','option_groups','options',
    'customers','table_sessions','orders','order_items','service_calls',
    'tenant_counters','receipts','login_attempts','audit_log'
  ] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON app.%I
         USING (tenant_id = app.current_tenant())
         WITH CHECK (tenant_id = app.current_tenant())', t);
  END LOOP;
END $$;

------------------------------------------------------------
-- ٢) جداول المنصة: RLS شغالة، والتطبيق مايشوفش منها غير مطعمه
------------------------------------------------------------
ALTER TABLE app.tenants          ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.subscriptions    ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.platform_admins  ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.schema_migrations ENABLE ROW LEVEL SECURITY;

CREATE POLICY app_own_tenant ON app.tenants FOR SELECT TO lahza_app
  USING (id = app.current_tenant());
CREATE POLICY platform_all ON app.tenants FOR ALL TO lahza_platform
  USING (true) WITH CHECK (true);
CREATE POLICY platform_all ON app.subscriptions FOR ALL TO lahza_platform
  USING (true) WITH CHECK (true);
CREATE POLICY platform_read ON app.platform_admins FOR SELECT TO lahza_platform
  USING (active);

------------------------------------------------------------
-- ٣) الصلاحيات: أقل حاجة لازمة لكل رول
------------------------------------------------------------
REVOKE ALL ON ALL TABLES IN SCHEMA app FROM PUBLIC;

GRANT SELECT ON app.tenants TO lahza_app;
GRANT SELECT, UPDATE                 ON app.tenant_settings  TO lahza_app;
GRANT SELECT, INSERT, UPDATE         ON app.staff_users      TO lahza_app;
GRANT SELECT, INSERT, UPDATE         ON app.dining_tables    TO lahza_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.menu_categories  TO lahza_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.menu_items       TO lahza_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.option_groups    TO lahza_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.options          TO lahza_app;
GRANT SELECT, INSERT, UPDATE         ON app.customers        TO lahza_app;
GRANT SELECT, INSERT, UPDATE         ON app.table_sessions   TO lahza_app;
GRANT SELECT, INSERT, UPDATE         ON app.orders           TO lahza_app;
GRANT SELECT, INSERT                 ON app.order_items      TO lahza_app;
GRANT SELECT, INSERT, UPDATE         ON app.service_calls    TO lahza_app;
GRANT SELECT, INSERT, UPDATE         ON app.tenant_counters  TO lahza_app;
GRANT SELECT, INSERT                 ON app.receipts         TO lahza_app;   -- الفاتورة ثابتة
GRANT SELECT, INSERT, UPDATE, DELETE ON app.login_attempts   TO lahza_app;
GRANT SELECT, INSERT                 ON app.audit_log        TO lahza_app;   -- السجل مايتمسحش

GRANT SELECT, INSERT, UPDATE ON app.tenants         TO lahza_platform;
GRANT SELECT, INSERT, UPDATE ON app.subscriptions   TO lahza_platform;
GRANT SELECT                 ON app.platform_admins TO lahza_platform;

-- رولز Supabase العامة مالهاش أي دخل بالـ schema دي (حتى service_role).
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('REVOKE ALL ON SCHEMA app FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA app FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA app FROM %I', r);
      EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA app FROM %I', r);
    END IF;
  END LOOP;
END $$;

------------------------------------------------------------
-- ٤) الدوال
------------------------------------------------------------

-- من توكن الـ QR/NFC → المطعم والترابيزة. دي الحاجة الوحيدة اللي بتتعمل قبل
-- ما نعرف المطعم، فلازم تعدّي العزل، وبترجع أقل معلومة ممكنة.
CREATE FUNCTION app.resolve_table(p_token text)
RETURNS TABLE (tenant_id uuid, table_id uuid, tenant_status text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT t.tenant_id, t.id, n.status
  FROM app.dining_tables t
  JOIN app.tenants n ON n.id = t.tenant_id
  WHERE t.token = p_token AND t.active
$$;

-- من الـ slug (صفحات الموظفين) → المطعم.
CREATE FUNCTION app.resolve_tenant(p_slug text)
RETURNS TABLE (tenant_id uuid, tenant_status text)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT id, status FROM app.tenants WHERE slug = p_slug
$$;

-- الرقم الجاي لعدّاد في المطعم الحالي (ذرّي: طلبين في نفس اللحظة مياخدوش نفس الرقم).
CREATE FUNCTION app.next_number(p_name text) RETURNS bigint
LANGUAGE plpgsql VOLATILE
SET search_path = ''
AS $$
DECLARE v bigint;
BEGIN
  IF app.current_tenant() IS NULL THEN
    RAISE EXCEPTION 'tenant context missing' USING ERRCODE = '42501';
  END IF;
  INSERT INTO app.tenant_counters AS c (tenant_id, name, value)
  VALUES (app.current_tenant(), p_name, 1)
  ON CONFLICT (tenant_id, name) DO UPDATE SET value = c.value + 1
  RETURNING value INTO v;
  RETURN v;
END $$;

-- إنشاء مطعم كامل في خطوة واحدة. للوحة المنصة بس.
-- الـ hash بيتحسب في التطبيق (scrypt)؛ الداتابيز مابتشوفش الباسورد أبداً.
CREATE FUNCTION app.create_tenant(
  p_slug                text,
  p_name                text,
  p_table_count         int,
  p_manager_login       text,
  p_manager_name        text,
  p_manager_secret_hash text,
  p_color_primary       text DEFAULT '#1F2937',
  p_color_accent        text DEFAULT '#F59E0B'
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE v_id uuid;
BEGIN
  IF p_table_count IS NULL OR p_table_count NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'table count must be between 1 and 200' USING ERRCODE = '22023';
  END IF;

  INSERT INTO app.tenants (slug, name) VALUES (p_slug, p_name) RETURNING id INTO v_id;

  -- نشتغل جوه سياق المطعم الجديد عشان الـ policies تقبل
  PERFORM set_config('app.tenant_id', v_id::text, true);

  INSERT INTO app.tenant_settings (tenant_id, color_primary, color_accent)
  VALUES (v_id, p_color_primary, p_color_accent);

  INSERT INTO app.subscriptions (tenant_id) VALUES (v_id);

  INSERT INTO app.dining_tables (tenant_id, label, sort)
  SELECT v_id, g::text, g FROM generate_series(1, p_table_count) g;

  INSERT INTO app.staff_users (tenant_id, role, display_name, login, secret_hash, must_change_secret)
  VALUES (v_id, 'manager', p_manager_name, p_manager_login, p_manager_secret_hash, true);

  PERFORM set_config('app.tenant_id', '', true);
  RETURN v_id;
END $$;

REVOKE ALL ON FUNCTION app.resolve_table(text)  FROM PUBLIC;
REVOKE ALL ON FUNCTION app.resolve_tenant(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.next_number(text)    FROM PUBLIC;
REVOKE ALL ON FUNCTION app.create_tenant(text,text,int,text,text,text,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.current_tenant()     FROM PUBLIC;
REVOKE ALL ON FUNCTION app.new_token()          FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.current_tenant()     TO lahza_app, lahza_platform;
GRANT EXECUTE ON FUNCTION app.new_token()          TO lahza_app;
GRANT EXECUTE ON FUNCTION app.resolve_table(text)  TO lahza_app;
GRANT EXECUTE ON FUNCTION app.resolve_tenant(text) TO lahza_app;
GRANT EXECUTE ON FUNCTION app.next_number(text)    TO lahza_app;
GRANT EXECUTE ON FUNCTION app.create_tenant(text,text,int,text,text,text,text,text) TO lahza_platform;
