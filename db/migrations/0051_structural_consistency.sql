-- =============================================================================
--  0051 · DB 审计第 5 批：结构一致性
--
--  1) 冗余 FK 复合一致性：子表同时存父 id 与 order_id 时，DB 保证父行
--     确实属于该订单（复合 FK）。存量若有不一致行：约束以 NOT VALID 落地
--     （新写入立即受约束），VALIDATE 失败只 NOTICE 不中断部署，清理存量后
--     重跑本迁移即可补验证；不一致清单见 check-product-data-quality.ts。
--  2) 触发器补盲区：超分配/超发货累计排除已取消父单、锁订单行防并发、
--     已取消父单禁止再写明细、取消恢复时复核累计、订单 BOM 改小/删配件
--     时复核已分配/已发货、核销往来单位一致性、报关附件归属、订单终态
--     不可复活。
--  3) 低成本 CHECK 补齐（金额非负、批次号、JSON 顶层形状等），同样
--     NOT VALID + 尝试 VALIDATE，存量脏数据不中断部署。
--  4) 汇率快照字段：payments / tax_rebate_records / quotes 增加
--     exchange_rate_date + exchange_rate_source（quotes 另加 rate_to_cny），
--     存量 CNY 行确定性回填，非 CNY 旧行来源不可知留 NULL 不伪造。
--  幂等：约束存在性检查、触发器先 DROP 再 CREATE、ADD COLUMN IF NOT EXISTS。
-- =============================================================================

-- ─── 1) 父表复合唯一键（供复合 FK 引用）─────────────────────────────────────
CREATE UNIQUE INDEX IF NOT EXISTS uq_sub_contracts_id_order
  ON erp.sub_contracts (id, order_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_shipments_id_order
  ON erp.shipments (id, order_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_customs_declarations_id_order
  ON erp.customs_declarations (id, order_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_customs_declarations_id_shipment
  ON erp.customs_declarations (id, shipment_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_order_files_id_order
  ON erp.order_files (id, order_id);

-- ─── 2) 复合 FK（NOT VALID 落地 + 尝试验证，存量不一致不中断）──────────────
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT * FROM (VALUES
      ('sub_contract_items', 'fk_sci_sub_contract_order',
       'FOREIGN KEY (sub_contract_id, order_id) REFERENCES erp.sub_contracts (id, order_id) ON DELETE CASCADE'),
      ('shipment_items', 'fk_shi_shipment_order',
       'FOREIGN KEY (shipment_id, order_id) REFERENCES erp.shipments (id, order_id) ON DELETE CASCADE'),
      ('customs_declarations', 'fk_cd_shipment_order',
       'FOREIGN KEY (shipment_id, order_id) REFERENCES erp.shipments (id, order_id) ON DELETE CASCADE'),
      ('incoming_invoices', 'fk_ii_shipment_order',
       'FOREIGN KEY (shipment_id, order_id) REFERENCES erp.shipments (id, order_id) ON DELETE SET NULL (shipment_id)'),
      ('tax_rebate_records', 'fk_trr_declaration_order',
       'FOREIGN KEY (customs_declaration_id, order_id) REFERENCES erp.customs_declarations (id, order_id)'),
      ('tax_rebate_records', 'fk_trr_declaration_shipment',
       'FOREIGN KEY (customs_declaration_id, shipment_id) REFERENCES erp.customs_declarations (id, shipment_id)'),
      ('tax_rebate_records', 'fk_trr_shipment_order',
       'FOREIGN KEY (shipment_id, order_id) REFERENCES erp.shipments (id, order_id)'),
      ('order_files', 'fk_of_source_file_order',
       'FOREIGN KEY (source_file_id, source_order_id) REFERENCES erp.order_files (id, order_id) ON DELETE SET NULL (source_file_id)')
    ) AS t(tbl, conname, def)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = c.conname AND conrelid = ('erp.' || c.tbl)::regclass
    ) THEN
      EXECUTE format('ALTER TABLE erp.%I ADD CONSTRAINT %I %s NOT VALID',
                     c.tbl, c.conname, c.def);
    END IF;
    BEGIN
      EXECUTE format('ALTER TABLE erp.%I VALIDATE CONSTRAINT %I', c.tbl, c.conname);
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE '约束 % 存在存量不一致行，保持 NOT VALID（新写入已受约束）；清理后重跑 0051 补验证。详情：%',
        c.conname, SQLERRM;
    END;
  END LOOP;
END $$;

-- ─── 3) 低成本 CHECK（同上 NOT VALID 策略）──────────────────────────────────
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT * FROM (VALUES
      ('orders', 'orders_total_amount_nonneg',
       'CHECK (total_amount IS NULL OR total_amount >= 0)'),
      ('sub_contracts', 'sub_contracts_amount_nonneg',
       'CHECK (amount IS NULL OR amount >= 0)'),
      ('shipments', 'shipments_batch_no_positive',
       'CHECK (batch_no > 0)'),
      ('shipments', 'shipments_delivered_after_ship',
       'CHECK (delivered_at IS NULL OR ship_date IS NULL OR delivered_at::date >= ship_date)'),
      ('quotes', 'quotes_amounts_nonneg',
       'CHECK ((estimated_unit_cost_cents IS NULL OR estimated_unit_cost_cents >= 0)
           AND (estimated_total_cost_cents IS NULL OR estimated_total_cost_cents >= 0)
           AND (quote_unit_price_cents IS NULL OR quote_unit_price_cents >= 0)
           AND (quote_total_cents IS NULL OR quote_total_cents >= 0))'),
      ('quotes', 'quotes_components_is_array',
       'CHECK (jsonb_typeof(components) = ''array'')'),
      ('quotes', 'quotes_reference_is_object',
       'CHECK (jsonb_typeof(reference) = ''object'')'),
      ('payments', 'payments_amount_cny_nonneg',
       'CHECK (amount_cny_cents IS NULL OR amount_cny_cents >= 0)'),
      ('customs_declarations', 'customs_declarations_totals_nonneg',
       'CHECK ((total_amount_cents IS NULL OR total_amount_cents >= 0)
           AND (total_cartons IS NULL OR total_cartons >= 0)
           AND (total_gross_kg IS NULL OR total_gross_kg >= 0)
           AND (total_net_kg IS NULL OR total_net_kg >= 0)
           AND (total_volume_cbm IS NULL OR total_volume_cbm >= 0))'),
      ('customs_declaration_lines', 'customs_lines_amounts_nonneg',
       'CHECK ((unit_price IS NULL OR unit_price >= 0)
           AND (total_amount_cents IS NULL OR total_amount_cents >= 0)
           AND (carton_gross_kg IS NULL OR carton_gross_kg >= 0)
           AND (carton_net_kg IS NULL OR carton_net_kg >= 0))'),
      ('tax_rebate_records', 'tax_rebate_deductible_nonneg',
       'CHECK (deductible_tax_cents >= 0)'),
      -- 价税合计≈金额+税额，容 2 分四舍五入差（真实发票偶有分位差）
      ('incoming_invoices', 'incoming_invoices_total_equals_parts',
       'CHECK (abs(total_cents - amount_cents - tax_cents) <= 2)'),
      ('product_templates', 'product_templates_usage_nonneg',
       'CHECK (usage_count >= 0)'),
      ('products', 'products_usage_nonneg',
       'CHECK (usage_count >= 0)')
    ) AS t(tbl, conname, def)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conname = c.conname AND conrelid = ('erp.' || c.tbl)::regclass
    ) THEN
      EXECUTE format('ALTER TABLE erp.%I ADD CONSTRAINT %I %s NOT VALID',
                     c.tbl, c.conname, c.def);
    END IF;
    BEGIN
      EXECUTE format('ALTER TABLE erp.%I VALIDATE CONSTRAINT %I', c.tbl, c.conname);
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE '约束 % 存在存量违规行，保持 NOT VALID（新写入已受约束）；清理后重跑 0051 补验证。详情：%',
        c.conname, SQLERRM;
    END;
  END LOOP;
END $$;

-- ─── 4) 汇率快照字段 ────────────────────────────────────────────────────────
ALTER TABLE erp.payments
  ADD COLUMN IF NOT EXISTS exchange_rate_date date,
  ADD COLUMN IF NOT EXISTS exchange_rate_source text;
ALTER TABLE erp.tax_rebate_records
  ADD COLUMN IF NOT EXISTS exchange_rate_date date,
  ADD COLUMN IF NOT EXISTS exchange_rate_source text;
ALTER TABLE erp.quotes
  ADD COLUMN IF NOT EXISTS rate_to_cny numeric(14, 6)
    CHECK (rate_to_cny IS NULL OR rate_to_cny > 0),
  ADD COLUMN IF NOT EXISTS exchange_rate_date date,
  ADD COLUMN IF NOT EXISTS exchange_rate_source text;

COMMENT ON COLUMN erp.payments.exchange_rate_date IS
  '汇率快照日期：维护汇率为实际 rate_date，手动填写为收付日期，CNY 为收付日期；NULL=历史未知';
COMMENT ON COLUMN erp.payments.exchange_rate_source IS
  '汇率快照来源：maintained=汇率表 / manual=手动填写 / cny=人民币固定 1；NULL=历史未知';
COMMENT ON COLUMN erp.tax_rebate_records.exchange_rate_date IS
  '汇率快照日期：维护汇率为实际 rate_date，CNY 为出口日期；NULL=历史未知';
COMMENT ON COLUMN erp.tax_rebate_records.exchange_rate_source IS
  '汇率快照来源：maintained / manual / cny；NULL=历史未知';
COMMENT ON COLUMN erp.quotes.rate_to_cny IS
  '报价保存时汇率快照（1 单位报价币种 = rate_to_cny 元），供事后复现测算';

-- 存量 CNY 行确定性回填；非 CNY 旧行来源不可知，留 NULL 不伪造
UPDATE erp.payments
   SET exchange_rate_date = paid_on, exchange_rate_source = 'cny'
 WHERE currency = 'CNY' AND exchange_rate_source IS NULL;
UPDATE erp.tax_rebate_records
   SET exchange_rate_date = export_date, exchange_rate_source = 'cny'
 WHERE currency = 'CNY' AND exchange_rate_source IS NULL AND export_date IS NOT NULL;

-- ─── 5) 超分配/超发货触发器升级 ─────────────────────────────────────────────
-- 变化：锁订单行串行化同订单并发写入；累计排除已取消父单；
-- 已取消父单禁止再写明细；错误信息中文且不带内部 id。
CREATE OR REPLACE FUNCTION erp.check_allocation_within_bom()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
  v_bom_quantity int;
  v_allocated    int;
  v_parent_status erp.subcontract_status;
BEGIN
  PERFORM 1 FROM erp.orders WHERE id = NEW.order_id FOR UPDATE;

  SELECT status INTO v_parent_status
    FROM erp.sub_contracts WHERE id = NEW.sub_contract_id;
  IF v_parent_status = 'cancelled' THEN
    RAISE EXCEPTION '该子合同已取消，不能再分配配件数量'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT
    (CASE WHEN (it ->> 'quantity') ~ '^\d+$' THEN (it ->> 'quantity')::int ELSE 0 END)
    * (CASE WHEN (it ->> 'productSets') ~ '^\d+$' THEN (it ->> 'productSets')::int ELSE 1 END)
    INTO v_bom_quantity
  FROM erp.orders o,
       jsonb_array_elements(o.components -> 'items') AS it
  WHERE o.id = NEW.order_id
    AND it ->> 'id' = NEW.component_id;

  IF v_bom_quantity IS NULL THEN
    RAISE EXCEPTION '该配件不在订单 BOM 中，请刷新后重新拆单'
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  SELECT COALESCE(SUM(sci.allocated_quantity), 0) + NEW.allocated_quantity
    INTO v_allocated
  FROM erp.sub_contract_items sci
  JOIN erp.sub_contracts sc ON sc.id = sci.sub_contract_id
  WHERE sci.order_id = NEW.order_id
    AND sci.component_id = NEW.component_id
    AND sci.id IS DISTINCT FROM NEW.id
    AND sc.status <> 'cancelled';

  IF v_allocated > v_bom_quantity THEN
    RAISE EXCEPTION '配件累计分配量 % 超过 BOM 总量 %，请减少分配数量',
      v_allocated, v_bom_quantity
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION erp.check_shipment_within_bom()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
  v_bom_quantity int;
  v_shipped      int;
  v_parent_status erp.shipment_status;
BEGIN
  PERFORM 1 FROM erp.orders WHERE id = NEW.order_id FOR UPDATE;

  SELECT status INTO v_parent_status
    FROM erp.shipments WHERE id = NEW.shipment_id;
  IF v_parent_status = 'cancelled' THEN
    RAISE EXCEPTION '该发货批次已取消，不能再登记发货数量'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT
    (CASE WHEN (it ->> 'quantity') ~ '^\d+$' THEN (it ->> 'quantity')::int ELSE 0 END)
    * (CASE WHEN (it ->> 'productSets') ~ '^\d+$' THEN (it ->> 'productSets')::int ELSE 1 END)
    INTO v_bom_quantity
  FROM erp.orders o,
       jsonb_array_elements(o.components -> 'items') AS it
  WHERE o.id = NEW.order_id
    AND it ->> 'id' = NEW.component_id;

  IF v_bom_quantity IS NULL THEN
    RAISE EXCEPTION '该配件不在订单 BOM 中，请刷新后重新发货'
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  SELECT COALESCE(SUM(si.quantity), 0) + NEW.quantity
    INTO v_shipped
  FROM erp.shipment_items si
  JOIN erp.shipments s ON s.id = si.shipment_id
  WHERE si.order_id = NEW.order_id
    AND si.component_id = NEW.component_id
    AND si.id IS DISTINCT FROM NEW.id
    AND s.status <> 'cancelled';

  IF v_shipped > v_bom_quantity THEN
    RAISE EXCEPTION '配件累计发货量 % 超过 BOM 总量 %，请减少发货数量',
      v_shipped, v_bom_quantity
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

-- 取消的父单恢复（cancelled → 非 cancelled）时复核其全部明细累计，
-- 防取消期间额度被其他单占用后恢复造成超分配/超发货。
CREATE OR REPLACE FUNCTION erp.recheck_sub_contract_restore()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
  r record;
  v_bom_quantity int;
  v_allocated int;
BEGIN
  IF OLD.status = 'cancelled' AND NEW.status <> 'cancelled' THEN
    PERFORM 1 FROM erp.orders WHERE id = NEW.order_id FOR UPDATE;
    FOR r IN
      SELECT component_id, allocated_quantity
        FROM erp.sub_contract_items WHERE sub_contract_id = NEW.id
    LOOP
      SELECT
        (CASE WHEN (it ->> 'quantity') ~ '^\d+$' THEN (it ->> 'quantity')::int ELSE 0 END)
        * (CASE WHEN (it ->> 'productSets') ~ '^\d+$' THEN (it ->> 'productSets')::int ELSE 1 END)
        INTO v_bom_quantity
      FROM erp.orders o,
           jsonb_array_elements(o.components -> 'items') AS it
      WHERE o.id = NEW.order_id AND it ->> 'id' = r.component_id;
      IF v_bom_quantity IS NULL THEN
        RAISE EXCEPTION '子合同中有配件已不在订单 BOM 中，不能恢复该子合同'
          USING ERRCODE = 'check_violation';
      END IF;
      SELECT COALESCE(SUM(sci.allocated_quantity), 0)
        INTO v_allocated
      FROM erp.sub_contract_items sci
      JOIN erp.sub_contracts sc ON sc.id = sci.sub_contract_id
      WHERE sci.order_id = NEW.order_id
        AND sci.component_id = r.component_id
        AND (sc.status <> 'cancelled' OR sc.id = NEW.id);
      -- BEFORE 触发器时库中状态仍为 cancelled，累计须显式含自身明细
      IF v_allocated > v_bom_quantity THEN
        RAISE EXCEPTION '恢复该子合同会使配件累计分配量 % 超过 BOM 总量 %，请先调整其他子合同分配',
          v_allocated, v_bom_quantity
          USING ERRCODE = 'check_violation';
      END IF;
    END LOOP;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_recheck_sub_contract_restore ON erp.sub_contracts;
CREATE TRIGGER trg_recheck_sub_contract_restore
  BEFORE UPDATE OF status ON erp.sub_contracts
  FOR EACH ROW EXECUTE FUNCTION erp.recheck_sub_contract_restore();

CREATE OR REPLACE FUNCTION erp.recheck_shipment_restore()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
  r record;
  v_bom_quantity int;
  v_shipped int;
BEGIN
  IF OLD.status = 'cancelled' AND NEW.status <> 'cancelled' THEN
    PERFORM 1 FROM erp.orders WHERE id = NEW.order_id FOR UPDATE;
    FOR r IN
      SELECT component_id, quantity
        FROM erp.shipment_items WHERE shipment_id = NEW.id
    LOOP
      SELECT
        (CASE WHEN (it ->> 'quantity') ~ '^\d+$' THEN (it ->> 'quantity')::int ELSE 0 END)
        * (CASE WHEN (it ->> 'productSets') ~ '^\d+$' THEN (it ->> 'productSets')::int ELSE 1 END)
        INTO v_bom_quantity
      FROM erp.orders o,
           jsonb_array_elements(o.components -> 'items') AS it
      WHERE o.id = NEW.order_id AND it ->> 'id' = r.component_id;
      IF v_bom_quantity IS NULL THEN
        RAISE EXCEPTION '发货批次中有配件已不在订单 BOM 中，不能恢复该批次'
          USING ERRCODE = 'check_violation';
      END IF;
      SELECT COALESCE(SUM(si.quantity), 0)
        INTO v_shipped
      FROM erp.shipment_items si
      JOIN erp.shipments s ON s.id = si.shipment_id
      WHERE si.order_id = NEW.order_id
        AND si.component_id = r.component_id
        AND (s.status <> 'cancelled' OR s.id = NEW.id);
      IF v_shipped > v_bom_quantity THEN
        RAISE EXCEPTION '恢复该发货批次会使配件累计发货量 % 超过 BOM 总量 %，请先调整其他批次',
          v_shipped, v_bom_quantity
          USING ERRCODE = 'check_violation';
      END IF;
    END LOOP;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_recheck_shipment_restore ON erp.shipments;
CREATE TRIGGER trg_recheck_shipment_restore
  BEFORE UPDATE OF status ON erp.shipments
  FOR EACH ROW EXECUTE FUNCTION erp.recheck_shipment_restore();

-- ─── 6) 订单 BOM 改小/删配件复核 ────────────────────────────────────────────
-- 已分配（未取消子合同）或已发货（未取消批次）的配件：总量改到低于
-- 已分配/已发货、或整行删除，一律拦截，避免引用悬空与口径倒挂。
CREATE OR REPLACE FUNCTION erp.check_order_bom_shrink()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
  r record;
  v_new_qty int;
BEGIN
  IF NEW.components IS NOT DISTINCT FROM OLD.components THEN
    RETURN NEW;
  END IF;
  FOR r IN
    SELECT component_id,
           COALESCE(SUM(allocated), 0) AS allocated,
           COALESCE(SUM(shipped), 0) AS shipped
    FROM (
      SELECT sci.component_id, sci.allocated_quantity AS allocated, 0 AS shipped
        FROM erp.sub_contract_items sci
        JOIN erp.sub_contracts sc ON sc.id = sci.sub_contract_id
       WHERE sci.order_id = NEW.id AND sc.status <> 'cancelled'
      UNION ALL
      SELECT si.component_id, 0, si.quantity
        FROM erp.shipment_items si
        JOIN erp.shipments s ON s.id = si.shipment_id
       WHERE si.order_id = NEW.id AND s.status <> 'cancelled'
    ) u
    GROUP BY component_id
  LOOP
    SELECT
      (CASE WHEN (it ->> 'quantity') ~ '^\d+$' THEN (it ->> 'quantity')::int ELSE 0 END)
      * (CASE WHEN (it ->> 'productSets') ~ '^\d+$' THEN (it ->> 'productSets')::int ELSE 1 END)
      INTO v_new_qty
    FROM jsonb_array_elements(
           CASE WHEN jsonb_typeof(NEW.components -> 'items') = 'array'
                THEN NEW.components -> 'items' ELSE '[]'::jsonb END) AS it
    WHERE it ->> 'id' = r.component_id;
    IF v_new_qty IS NULL THEN
      RAISE EXCEPTION '该配件已有子合同分配或发货记录，不能从订单 BOM 中删除；请先取消相关子合同/发货批次'
        USING ERRCODE = 'check_violation';
    END IF;
    IF v_new_qty < r.allocated THEN
      RAISE EXCEPTION '配件总量改到 % 后低于已分配量 %，请先调整子合同分配',
        v_new_qty, r.allocated
        USING ERRCODE = 'check_violation';
    END IF;
    IF v_new_qty < r.shipped THEN
      RAISE EXCEPTION '配件总量改到 % 后低于已发货量 %，不能改小',
        v_new_qty, r.shipped
        USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_check_order_bom_shrink ON erp.orders;
CREATE TRIGGER trg_check_order_bom_shrink
  BEFORE UPDATE OF components ON erp.orders
  FOR EACH ROW EXECUTE FUNCTION erp.check_order_bom_shrink();

-- ─── 7) 订单终态不可复活（状态机 DB 兜底）───────────────────────────────────
-- 应用层跳转表 + 发货自动推进负责正常流转；DB 只拦终态被改回非终态，
-- 防直写/脚本绕过。终态之间互改（如 cancelled→closed）同样拦截。
CREATE OR REPLACE FUNCTION erp.check_order_terminal_status()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('order_archived', 'closed', 'cancelled')
     AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION '订单已处于终态（归档/关闭/取消），不能再变更状态'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_check_order_terminal_status ON erp.orders;
CREATE TRIGGER trg_check_order_terminal_status
  BEFORE UPDATE OF status ON erp.orders
  FOR EACH ROW EXECUTE FUNCTION erp.check_order_terminal_status();

-- ─── 8) 核销往来单位一致性 ──────────────────────────────────────────────────
-- 收款核销的订单必须属于付款客户；付款核销的子合同/进项发票必须属于
-- 付款供应商。应用层已校验，DB 兜底防直写绕过。
CREATE OR REPLACE FUNCTION erp.check_payment_allocation_party()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
  v_direction text;
  v_customer_id uuid;
  v_supplier_id uuid;
  v_target_customer uuid;
  v_target_supplier uuid;
BEGIN
  SELECT direction, customer_id, supplier_id
    INTO v_direction, v_customer_id, v_supplier_id
    FROM erp.payments WHERE id = NEW.payment_id;
  IF NOT FOUND THEN
    RETURN NEW; -- FK 本身会拦截
  END IF;
  IF NEW.order_id IS NOT NULL THEN
    SELECT customer_id INTO v_target_customer FROM erp.orders WHERE id = NEW.order_id;
    IF v_direction <> 'in' OR v_target_customer IS DISTINCT FROM v_customer_id THEN
      RAISE EXCEPTION '核销订单不属于该收款客户，不能核销'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.sub_contract_id IS NOT NULL THEN
    SELECT supplier_id INTO v_target_supplier
      FROM erp.sub_contracts WHERE id = NEW.sub_contract_id;
    IF v_direction <> 'out' OR v_target_supplier IS DISTINCT FROM v_supplier_id THEN
      RAISE EXCEPTION '核销子合同不属于该付款供应商，不能核销'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.incoming_invoice_id IS NOT NULL THEN
    SELECT supplier_id INTO v_target_supplier
      FROM erp.incoming_invoices WHERE id = NEW.incoming_invoice_id;
    IF v_direction <> 'out'
       OR (v_target_supplier IS NOT NULL
           AND v_target_supplier IS DISTINCT FROM v_supplier_id) THEN
      RAISE EXCEPTION '核销进项发票不属于该付款供应商，不能核销'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_check_payment_allocation_party ON erp.payment_allocations;
CREATE TRIGGER trg_check_payment_allocation_party
  BEFORE INSERT OR UPDATE ON erp.payment_allocations
  FOR EACH ROW EXECUTE FUNCTION erp.check_payment_allocation_party();

-- ─── 9) 报关附件归属一致性 ──────────────────────────────────────────────────
-- 附件挂的订单文件必须属于报关单所在订单，防跨订单串文件。
CREATE OR REPLACE FUNCTION erp.check_customs_attachment_order()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
  v_decl_order uuid;
  v_file_order uuid;
BEGIN
  SELECT order_id INTO v_decl_order
    FROM erp.customs_declarations WHERE id = NEW.declaration_id;
  SELECT order_id INTO v_file_order
    FROM erp.order_files WHERE id = NEW.order_file_id;
  IF v_decl_order IS NOT NULL AND v_file_order IS NOT NULL
     AND v_decl_order IS DISTINCT FROM v_file_order THEN
    RAISE EXCEPTION '该订单文件不属于报关单所在订单，不能作为报关附件'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_check_customs_attachment_order
  ON erp.customs_declaration_attachments;
CREATE TRIGGER trg_check_customs_attachment_order
  BEFORE INSERT OR UPDATE ON erp.customs_declaration_attachments
  FOR EACH ROW EXECUTE FUNCTION erp.check_customs_attachment_order();

-- ─── 10) 分配视图累计排除已取消父单（与触发器口径一致）────────────────────
CREATE OR REPLACE VIEW erp.v_component_allocation AS
SELECT
  o.id            AS order_id,
  o.code          AS order_code,
  it ->> 'id'     AS component_id,
  it ->> 'type'   AS component_type,
  it ->> 'alias'  AS alias,
  (CASE WHEN (it ->> 'quantity') ~ '^\d+$' THEN (it ->> 'quantity')::int ELSE 0 END)
    * (CASE WHEN (it ->> 'productSets') ~ '^\d+$' THEN (it ->> 'productSets')::int ELSE 1 END)
    AS bom_quantity,
  COALESCE(sa.allocated, 0)                     AS allocated_quantity,
  COALESCE(sh.shipped, 0)                       AS shipped_quantity,
  ((CASE WHEN (it ->> 'quantity') ~ '^\d+$' THEN (it ->> 'quantity')::int ELSE 0 END)
    * (CASE WHEN (it ->> 'productSets') ~ '^\d+$' THEN (it ->> 'productSets')::int ELSE 1 END))
    - COALESCE(sa.allocated, 0)                 AS unallocated_quantity,
  ((CASE WHEN (it ->> 'quantity') ~ '^\d+$' THEN (it ->> 'quantity')::int ELSE 0 END)
    * (CASE WHEN (it ->> 'productSets') ~ '^\d+$' THEN (it ->> 'productSets')::int ELSE 1 END))
    - COALESCE(sh.shipped, 0)                   AS unshipped_quantity
FROM erp.orders o
CROSS JOIN LATERAL jsonb_array_elements(o.components -> 'items') AS it
LEFT JOIN LATERAL (
  SELECT SUM(sci.allocated_quantity)::int AS allocated
  FROM erp.sub_contract_items sci
  JOIN erp.sub_contracts sc ON sc.id = sci.sub_contract_id
  WHERE sci.order_id = o.id AND sci.component_id = it ->> 'id'
    AND sc.status <> 'cancelled'
) sa ON TRUE
LEFT JOIN LATERAL (
  SELECT SUM(si.quantity)::int AS shipped
  FROM erp.shipment_items si
  JOIN erp.shipments sh2 ON sh2.id = si.shipment_id
  WHERE si.order_id = o.id AND si.component_id = it ->> 'id'
    AND sh2.status <> 'cancelled'
) sh ON TRUE;
