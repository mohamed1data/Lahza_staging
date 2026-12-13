-- 0008 — إعداد لكل مطعم: الدفع قبل التحضير
ALTER TABLE app.tenant_settings ADD COLUMN pay_first boolean NOT NULL DEFAULT false;
