-- 0005 — الولاء
-- القاعدة: زيارة واحدة بس لكل عميل في "يوم العمل"، مهما غيّر الترابيزة أو عمل فواتير.
-- الزيارة بتتسجل لما الفاتورة تطلع (اتدفع فعلاً)، مش لما يطلب.
-- يوم العمل بيبدأ الساعة ٦ الصبح بتوقيت القاهرة (قابل للتغيير لكل مطعم)،
-- عشان زبون الساعة ١١ بالليل وواحدة بعد نص الليل يبقوا نفس الزيارة.

ALTER TABLE app.tenant_settings
  ADD COLUMN loyalty_day_starts_hour int NOT NULL DEFAULT 6
  CHECK (loyalty_day_starts_hour BETWEEN 0 AND 12);

-- الفاتورة بتعرف العميل (لو مسجّل). بيتكتب وقت الإصدار ومابيتغيرش بعدها.
ALTER TABLE app.receipts ADD COLUMN customer_id uuid;
ALTER TABLE app.receipts ADD CONSTRAINT receipts_customer_fk
  FOREIGN KEY (tenant_id, customer_id) REFERENCES app.customers(tenant_id, id);

CREATE TABLE app.loyalty_rewards (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES app.tenants(id) ON DELETE CASCADE,
  customer_id          uuid NOT NULL,
  status               text NOT NULL DEFAULT 'available' CHECK (status IN ('available','redeemed')),
  earned_at            timestamptz NOT NULL DEFAULT now(),
  redeemed_at          timestamptz,
  redeemed_receipt_id  uuid,
  UNIQUE (tenant_id, id),
  CHECK ((status = 'redeemed') = (redeemed_at IS NOT NULL AND redeemed_receipt_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, customer_id)         REFERENCES app.customers(tenant_id, id),
  FOREIGN KEY (tenant_id, redeemed_receipt_id) REFERENCES app.receipts(tenant_id, id)
);
-- الهدية تتصرف على فاتورة واحدة بس
CREATE UNIQUE INDEX loyalty_rewards_one_per_receipt ON app.loyalty_rewards (tenant_id, redeemed_receipt_id) WHERE redeemed_receipt_id IS NOT NULL;

CREATE TABLE app.loyalty_visits (
  tenant_id     uuid NOT NULL REFERENCES app.tenants(id) ON DELETE CASCADE,
  customer_id   uuid NOT NULL,
  business_day  date NOT NULL,
  receipt_id    uuid NOT NULL,
  reward_id     uuid,   -- اتحسبت في هدية؟ (NULL = لسه في الدورة الحالية)
  created_at    timestamptz NOT NULL DEFAULT now(),
  -- ده قلب القاعدة: زيارة واحدة لكل عميل في اليوم، الداتابيز نفسها بتمنع التانية
  PRIMARY KEY (tenant_id, customer_id, business_day),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES app.customers(tenant_id, id),
  FOREIGN KEY (tenant_id, receipt_id)  REFERENCES app.receipts(tenant_id, id),
  FOREIGN KEY (tenant_id, reward_id)   REFERENCES app.loyalty_rewards(tenant_id, id)
);
CREATE INDEX loyalty_visits_open ON app.loyalty_visits (tenant_id, customer_id) WHERE reward_id IS NULL;

ALTER TABLE app.loyalty_rewards ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.loyalty_rewards FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON app.loyalty_rewards
  USING (tenant_id = app.current_tenant()) WITH CHECK (tenant_id = app.current_tenant());

ALTER TABLE app.loyalty_visits ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.loyalty_visits FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON app.loyalty_visits
  USING (tenant_id = app.current_tenant()) WITH CHECK (tenant_id = app.current_tenant());

GRANT SELECT ON app.loyalty_visits  TO lahza_app;   -- الكتابة من الدالة بس
GRANT SELECT ON app.loyalty_rewards TO lahza_app;   -- الكتابة من الدوال بس

------------------------------------------------------------
-- تسجيل الزيارة: بتتنادى في نفس الـ transaction اللي الفاتورة طلعت فيه.
-- بترجع للعميل: اتحسبت ولا لأ، فاضل كام زيارة، وكسب هدية دلوقتي ولا لأ.
------------------------------------------------------------
CREATE FUNCTION app.record_visit(p_receipt_id uuid)
RETURNS TABLE (customer_id uuid, counted boolean, visits_in_cycle int, visits_required int, reward_id uuid)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant   uuid := app.current_tenant();
  v_customer uuid;
  v_issued   timestamptz;
  v_enabled  boolean;
  v_needed   int;
  v_hour     int;
  v_day      date;
  v_rows     int;
  v_open     int;
  v_reward   uuid;
BEGIN
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'tenant context missing' USING ERRCODE = '42501';
  END IF;

  SELECT r.customer_id, r.issued_at INTO v_customer, v_issued
  FROM app.receipts r WHERE r.id = p_receipt_id AND r.tenant_id = v_tenant;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'receipt not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT s.loyalty_enabled, s.loyalty_visits, s.loyalty_day_starts_hour
  INTO v_enabled, v_needed, v_hour
  FROM app.tenant_settings s WHERE s.tenant_id = v_tenant;

  IF v_customer IS NULL OR NOT v_enabled THEN
    RETURN;  -- مفيش عميل مسجّل أو الولاء مقفول: مفيش حاجة تتحسب
  END IF;

  -- قفل العميل: لو فاتورتين طلعوا له في نفس اللحظة، واحدة بس تحسب الهدية
  PERFORM 1 FROM app.customers c WHERE c.id = v_customer AND c.tenant_id = v_tenant FOR UPDATE;

  v_day := ((v_issued AT TIME ZONE 'Africa/Cairo') - make_interval(hours => v_hour))::date;

  INSERT INTO app.loyalty_visits (tenant_id, customer_id, business_day, receipt_id)
  VALUES (v_tenant, v_customer, v_day, p_receipt_id)
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_rows = ROW_COUNT;

  SELECT count(*)::int INTO v_open
  FROM app.loyalty_visits v
  WHERE v.tenant_id = v_tenant AND v.customer_id = v_customer AND v.reward_id IS NULL;

  IF v_rows = 1 AND v_open >= v_needed THEN
    INSERT INTO app.loyalty_rewards (tenant_id, customer_id)
    VALUES (v_tenant, v_customer) RETURNING id INTO v_reward;

    UPDATE app.loyalty_visits v SET reward_id = v_reward
    WHERE (v.tenant_id, v.customer_id, v.business_day) IN (
      SELECT x.tenant_id, x.customer_id, x.business_day FROM app.loyalty_visits x
      WHERE x.tenant_id = v_tenant AND x.customer_id = v_customer AND x.reward_id IS NULL
      ORDER BY x.business_day LIMIT v_needed);

    v_open := v_open - v_needed;
  END IF;

  RETURN QUERY SELECT v_customer, v_rows = 1, v_open, v_needed, v_reward;
END $$;

-- صرف الهدية على فاتورة. مرة واحدة بس، وللعميل صاحبها بس.
CREATE FUNCTION app.redeem_reward(p_reward_id uuid, p_receipt_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE v_tenant uuid := app.current_tenant(); v_rows int;
BEGIN
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'tenant context missing' USING ERRCODE = '42501';
  END IF;
  UPDATE app.loyalty_rewards w
  SET status = 'redeemed', redeemed_at = now(), redeemed_receipt_id = p_receipt_id
  WHERE w.id = p_reward_id AND w.tenant_id = v_tenant AND w.status = 'available'
    AND EXISTS (SELECT 1 FROM app.receipts r
                WHERE r.id = p_receipt_id AND r.tenant_id = v_tenant AND r.customer_id = w.customer_id);
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows = 1;
END $$;

REVOKE ALL ON FUNCTION app.record_visit(uuid)        FROM PUBLIC;
REVOKE ALL ON FUNCTION app.redeem_reward(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_visit(uuid)        TO lahza_app;
GRANT EXECUTE ON FUNCTION app.redeem_reward(uuid, uuid) TO lahza_app;

-- الدوال دي SECURITY DEFINER (عشان التطبيق مايقدرش يكتب زيارات بإيده)، فبتشتغل
-- كصاحب الجداول اللي عليه FORCE RLS. هي نفسها بتفلتر بـ v_tenant في كل استعلام،
-- والـ policy بتسمح لأن السياق متحدد من التطبيق. نفس سياق التطبيق، صلاحيات أوسع للكتابة بس.
