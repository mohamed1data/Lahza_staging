-- 0007 — حد المحاولات لكل كود ترابيزة (بدل قفل الترابيزة كلها).
-- ٣٠ محاولة غلط على الكود → الكود يتلغي، والكاشير يطلّع كود جديد.
-- اللي دخلوا قبل كده بيكملوا عادي (دخولهم مربوط بالجلسة مش بالكود).
ALTER TABLE app.table_sessions
  ADD COLUMN failed_joins int NOT NULL DEFAULT 0 CHECK (failed_joins >= 0),
  ADD COLUMN code_locked boolean NOT NULL DEFAULT false;
