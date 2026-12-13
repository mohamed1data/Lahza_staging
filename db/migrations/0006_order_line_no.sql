-- 0006 — ترتيب سطور الطلب زي ما العميل طلبها (على الشاشة وفي الفاتورة).
ALTER TABLE app.order_items ADD COLUMN line_no smallint NOT NULL DEFAULT 0 CHECK (line_no BETWEEN 0 AND 99);
