-- =============================================================================
--  0047 · 数据库审计第 1 批：确定性缺陷 + 财务一致性（约束侧）
--
--  1) 导入审计 target CHECK 补 'order_file'（0035 漏列，该类审计永远写不进去）
--  2) ai_action_logs 加 payload_hash / lease_expires_at / attempt_count
--     （幂等键绑定用户+载荷；pending 租约过期可回收，不再崩溃永久卡死）
--  3) 币种统一大写 + ^[A-Z]{3}$ CHECK（旧 length=3 放行 usd/123 拆报表）
--  4) 供应商税号归一化部分唯一（存量已有重复时跳过建索引并 NOTICE，
--     应用层校验仍拦截新增重复；清理存量后重跑本迁移即可补建）
--  5) products.active 停用开关（建错商品身份可停用，AI 不再引用）
--  6) 补 FK 索引（删除父行/按 FK 查询不再全表扫描）
--  幂等：全部 IF NOT EXISTS / DO 块判存，重跑无副作用。
-- =============================================================================

-- ─── 1. 导入审计 target 补 order_file ────────────────────────────────────────
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint
             WHERE conname = 'assistant_file_import_audit_target_check'
               AND conrelid = 'erp.assistant_file_import_audit'::regclass) THEN
    ALTER TABLE erp.assistant_file_import_audit
      DROP CONSTRAINT assistant_file_import_audit_target_check;
  END IF;
  ALTER TABLE erp.assistant_file_import_audit
    ADD CONSTRAINT assistant_file_import_audit_target_check
    CHECK (target IN ('invoice', 'customer', 'supplier', 'payment', 'order', 'order_file'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ─── 2. AI 幂等租约与载荷绑定 ────────────────────────────────────────────────
ALTER TABLE erp.ai_action_logs
  ADD COLUMN IF NOT EXISTS payload_hash text,
  ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS attempt_count integer NOT NULL DEFAULT 1;

CREATE INDEX IF NOT EXISTS idx_ai_action_logs_pending_lease
  ON erp.ai_action_logs (lease_expires_at)
  WHERE status = 'pending';

-- ─── 3. 币种归一化 + CHECK ───────────────────────────────────────────────────
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'orders', 'sub_contracts', 'invoices', 'customs_declarations',
    'exchange_rates', 'quotes', 'order_manual_costs', 'payments',
    'tax_rebate_records'
  ] LOOP
    EXECUTE format(
      'UPDATE erp.%I SET currency = upper(btrim(currency)) WHERE currency <> upper(btrim(currency))', t);
    IF NOT EXISTS (SELECT 1 FROM pg_constraint
                   WHERE conname = t || '_currency_code_check'
                     AND conrelid = ('erp.' || t)::regclass) THEN
      -- 存量仍有非法币种（非三字母）时不强行加约束，避免部署中断；
      -- NOTICE 提示人工清理后重跑本迁移补建。
      BEGIN
        EXECUTE format(
          'ALTER TABLE erp.%I ADD CONSTRAINT %I CHECK (currency ~ ''^[A-Z]{3}$'')',
          t, t || '_currency_code_check');
      EXCEPTION WHEN check_violation THEN
        RAISE NOTICE '表 erp.% 存在非法币种值，跳过币种 CHECK，清理后重跑 0047 补建', t;
      END;
    END IF;
  END LOOP;
END $$;

-- ─── 4. 供应商税号归一化部分唯一 ─────────────────────────────────────────────
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM erp.suppliers
    WHERE tax_registration_no IS NOT NULL
      AND upper(regexp_replace(tax_registration_no, '[\s-]', '', 'g')) <> ''
    GROUP BY upper(regexp_replace(tax_registration_no, '[\s-]', '', 'g'))
    HAVING count(*) > 1
  ) THEN
    RAISE NOTICE '供应商税号存在存量重复，跳过唯一索引 uq_suppliers_tax_registration_no；清理重复后重跑 0047 补建（应用层已拦截新增重复）';
  ELSE
    CREATE UNIQUE INDEX IF NOT EXISTS uq_suppliers_tax_registration_no
      ON erp.suppliers (upper(regexp_replace(tax_registration_no, '[\s-]', '', 'g')))
      WHERE tax_registration_no IS NOT NULL
        AND upper(regexp_replace(tax_registration_no, '[\s-]', '', 'g')) <> '';
  END IF;
END $$;

-- ─── 5. products 停用开关 ────────────────────────────────────────────────────
ALTER TABLE erp.products
  ADD COLUMN IF NOT EXISTS active boolean NOT NULL DEFAULT true;

CREATE INDEX IF NOT EXISTS idx_products_customer_active
  ON erp.products (customer_id, normalized_name)
  WHERE active;

-- ─── 6. 补 FK 索引 ───────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_incoming_invoices_order
  ON erp.incoming_invoices (order_id) WHERE order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_incoming_invoices_shipment
  ON erp.incoming_invoices (shipment_id) WHERE shipment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_quotes_converted_order
  ON erp.quotes (converted_order_id) WHERE converted_order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_order_files_source_order
  ON erp.order_files (source_order_id) WHERE source_order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tax_rebate_records_shipment
  ON erp.tax_rebate_records (shipment_id) WHERE shipment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_tax_rebate_records_payment
  ON erp.tax_rebate_records (payment_id) WHERE payment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_customs_attachments_order_file
  ON erp.customs_declaration_attachments (order_file_id);
CREATE INDEX IF NOT EXISTS idx_dieline_projects_created_by
  ON erp.dieline_projects (created_by) WHERE created_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_dieline_projects_updated_by
  ON erp.dieline_projects (updated_by) WHERE updated_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_dieline_project_audit_project
  ON erp.dieline_project_audit (project_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_dieline_project_audit_actor
  ON erp.dieline_project_audit (actor_id) WHERE actor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_products_source_order
  ON erp.products (source_order_id) WHERE source_order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_product_templates_source_order
  ON erp.product_templates (source_order_id) WHERE source_order_id IS NOT NULL;
