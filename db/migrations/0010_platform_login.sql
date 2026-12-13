-- 0010 — قفل محاولات دخول أدمن المنصة
ALTER TABLE app.platform_admins
  ADD COLUMN failed_logins int NOT NULL DEFAULT 0,
  ADD COLUMN locked_until timestamptz;
GRANT UPDATE (failed_logins, locked_until) ON app.platform_admins TO lahza_platform;
CREATE POLICY platform_lock ON app.platform_admins FOR UPDATE TO lahza_platform USING (active) WITH CHECK (active);
