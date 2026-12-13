-- 0001 — الأساس: الرولز، الـ schema، ودوال مساعدة
-- الباسوردات مش هنا أبداً. بتتحط يدوي بعد الـ migration (شوف SETUP-AR.md).

-- رول التطبيق: كل requests المطاعم بتعدي منه. مفيش BYPASSRLS.
-- رول المنصة: لوحة الأدمن بتاعتك بس (إنشاء مطعم، الاشتراكات).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lahza_app') THEN
    CREATE ROLE lahza_app NOLOGIN NOINHERIT NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lahza_platform') THEN
    CREATE ROLE lahza_platform NOLOGIN NOINHERIT NOBYPASSRLS;
  END IF;
END $$;

-- الـ schema "app" مش "public": واجهة Supabase العامة (Data API) مش بتشوفها أصلاً.
REVOKE ALL ON SCHEMA app FROM PUBLIC;
GRANT USAGE ON SCHEMA app TO lahza_app, lahza_platform;

-- أي دالة جديدة في app محدش يقدر ينفذها إلا لو اديناه صلاحية صريحة.
ALTER DEFAULT PRIVILEGES IN SCHEMA app REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- المطعم الحالي للـ request. لو مش متحدد → NULL → الـ policies مش بترجع ولا صف.
CREATE FUNCTION app.current_tenant() RETURNS uuid
LANGUAGE sql STABLE
SET search_path = ''
AS $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;

-- توكن عشوائي ٢٢ حرف (128 bit) للـ QR والـ NFC.
CREATE FUNCTION app.new_token() RETURNS text
LANGUAGE sql VOLATILE
SET search_path = ''
AS $$
  SELECT translate(rtrim(encode(uuid_send(gen_random_uuid()), 'base64'), '='), '+/', '-_')
$$;

CREATE FUNCTION app.touch_updated_at() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

-- لكل تعديل على صنف: الـ version بيزيد واحد. التطبيق بيبعت الـ version اللي شايفه،
-- ولو حد تاني عدّل قبله التحديث بيرجع ٠ صفوف بدل ما يمسح شغله.
CREATE FUNCTION app.bump_version() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.version := OLD.version + 1;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
