-- 0004 — إصلاح: resolve_table كانت بترجع فاضي.
-- السبب: الدالة SECURITY DEFINER بتشتغل كصاحب الجداول، و FORCE RLS بيطبّق العزل عليه
-- هو كمان، ومفيش مطعم متحدد لسه (ده أصلاً اللي الدالة بتدوّر عليه).
-- الحل: صاحب الجداول بس (اللي بيشغّل الـ migrations) يقدر يقرا الترابيزات كلها.
-- lahza_app مالوش علاقة بالـ policy دي وفاضل معزول زي ما هو.
CREATE POLICY owner_resolve ON app.dining_tables FOR SELECT TO CURRENT_USER USING (true);
