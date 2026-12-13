-- 0009 — أصناف يرشّحها المطعم للزبون بعد ما يضيف صنف
ALTER TABLE app.menu_items ADD COLUMN is_featured boolean NOT NULL DEFAULT false;
