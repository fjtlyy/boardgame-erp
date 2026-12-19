-- =============================================================================
--  0055 · 订纸工单关联订单卡牌（自动生成/历史带入/成本候选）
--
--  背景：订纸工单（只记卡牌）与订单卡牌、成本计算卡牌互不关联，靠版名
--  字符串认领。本迁移给 paper_orders 补身份与状态：
--    · order_id/order_line_id/product_id/component_id 关联订单卡牌部件
--      （component_id 为订单 BOM item 稳定 id；投影行 id 每次重建会变，
--       不作外键目标，order_line_id 仅作当前投影指针可空）；
--    · supplier_id 计划/实际订纸供应商；
--    · source history/cost_calc/manual/legacy，status
--      draft/confirmed/ordered/cancelled/legacy（存量默认 legacy，
--      不冒充已确认）；生成依据/卡牌快照/候选方案 JSONB 快照；
--    · 套数/张数/纸张数量数值列与估算成本（分，管理员口径）；
--    · 同一订单同一卡牌部件至多一张未取消工单（部分唯一索引幂等防重）。
--  存量回填只做确定性关联：同客户且版名归一化与商品名精确相等才补
--  product_id；订单关联不猜，匹配不上留空由数据质量脚本出清单。
--  纸张数量拆成品/生产放数/调机/总量，并存公斤/令数/整令订购量、
--  拼版行列/实卡/白牌与门幅×裁切长方向字段，避免印数/放数语义混淆。
--  entity_audit 增 paper_order 实体类型。幂等：IF NOT EXISTS / DO 块。
-- =============================================================================

ALTER TABLE erp.paper_orders
  ADD COLUMN IF NOT EXISTS order_id uuid REFERENCES erp.orders (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS order_line_id uuid REFERENCES erp.order_lines (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS product_id uuid REFERENCES erp.products (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS component_id text,
  ADD COLUMN IF NOT EXISTS supplier_id uuid REFERENCES erp.suppliers (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'legacy',
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'legacy',
  ADD COLUMN IF NOT EXISTS generation_basis jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS card_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS candidate_options jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS selected_candidate_id text,
  ADD COLUMN IF NOT EXISTS spec_fingerprint text,
  ADD COLUMN IF NOT EXISTS is_stale boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS stale_reason text,
  ADD COLUMN IF NOT EXISTS order_sets integer CHECK (order_sets IS NULL OR order_sets >= 0),
  ADD COLUMN IF NOT EXISTS cards_per_set integer CHECK (cards_per_set IS NULL OR cards_per_set >= 0),
  ADD COLUMN IF NOT EXISTS total_cards bigint CHECK (total_cards IS NULL OR total_cards >= 0),
  ADD COLUMN IF NOT EXISTS print_sheets integer CHECK (print_sheets IS NULL OR print_sheets >= 0),
  ADD COLUMN IF NOT EXISTS waste_sheets integer CHECK (waste_sheets IS NULL OR waste_sheets >= 0),
  ADD COLUMN IF NOT EXISTS good_sheets integer CHECK (good_sheets IS NULL OR good_sheets >= 0),
  ADD COLUMN IF NOT EXISTS production_waste_sheets integer CHECK (production_waste_sheets IS NULL OR production_waste_sheets >= 0),
  ADD COLUMN IF NOT EXISTS debug_sheets integer CHECK (debug_sheets IS NULL OR debug_sheets >= 0),
  ADD COLUMN IF NOT EXISTS total_sheets integer CHECK (total_sheets IS NULL OR total_sheets >= 0),
  ADD COLUMN IF NOT EXISTS paper_weight_kg numeric(14,2) CHECK (paper_weight_kg IS NULL OR paper_weight_kg >= 0),
  ADD COLUMN IF NOT EXISTS paper_reams numeric(14,2) CHECK (paper_reams IS NULL OR paper_reams >= 0),
  ADD COLUMN IF NOT EXISTS order_quantity_sheets integer CHECK (order_quantity_sheets IS NULL OR order_quantity_sheets >= 0),
  ADD COLUMN IF NOT EXISTS order_reams integer CHECK (order_reams IS NULL OR order_reams >= 0),
  ADD COLUMN IF NOT EXISTS imposition_cols integer CHECK (imposition_cols IS NULL OR imposition_cols > 0),
  ADD COLUMN IF NOT EXISTS imposition_rows integer CHECK (imposition_rows IS NULL OR imposition_rows > 0),
  ADD COLUMN IF NOT EXISTS actual_cards_per_impression integer CHECK (actual_cards_per_impression IS NULL OR actual_cards_per_impression >= 0),
  ADD COLUMN IF NOT EXISTS blank_cards_per_impression integer CHECK (blank_cards_per_impression IS NULL OR blank_cards_per_impression >= 0),
  ADD COLUMN IF NOT EXISTS reel_width_mm numeric(10,2) CHECK (reel_width_mm IS NULL OR reel_width_mm > 0),
  ADD COLUMN IF NOT EXISTS cut_length_mm numeric(10,2) CHECK (cut_length_mm IS NULL OR cut_length_mm > 0),
  ADD COLUMN IF NOT EXISTS grain_direction text,
  ADD COLUMN IF NOT EXISTS rotate90 boolean,
  ADD COLUMN IF NOT EXISTS estimated_cost_cents bigint
    CHECK (estimated_cost_cents IS NULL OR estimated_cost_cents >= 0),
  ADD COLUMN IF NOT EXISTS paper_cost_cents bigint
    CHECK (paper_cost_cents IS NULL OR paper_cost_cents >= 0),
  ADD COLUMN IF NOT EXISTS confirmed_at timestamptz,
  ADD COLUMN IF NOT EXISTS confirmed_by uuid,
  ADD COLUMN IF NOT EXISTS ordered_at timestamptz,
  ADD COLUMN IF NOT EXISTS ordered_by uuid;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'paper_orders_source_check') THEN
    ALTER TABLE erp.paper_orders ADD CONSTRAINT paper_orders_source_check
      CHECK (source IN ('history', 'cost_calc', 'manual', 'legacy')) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'paper_orders_status_check') THEN
    ALTER TABLE erp.paper_orders ADD CONSTRAINT paper_orders_status_check
      CHECK (status IN ('draft', 'confirmed', 'ordered', 'cancelled', 'legacy')) NOT VALID;
  END IF;
  BEGIN
    ALTER TABLE erp.paper_orders VALIDATE CONSTRAINT paper_orders_source_check;
    ALTER TABLE erp.paper_orders VALIDATE CONSTRAINT paper_orders_status_check;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE '订纸工单 source/status 存量存在非法值，保持 NOT VALID；清理后重跑 0055。详情：%', SQLERRM;
  END;
END $$;

-- 幂等防重：同一订单同一卡牌部件至多一张未取消工单
CREATE UNIQUE INDEX IF NOT EXISTS uq_paper_orders_order_component_active
  ON erp.paper_orders (order_id, component_id)
  WHERE order_id IS NOT NULL AND component_id IS NOT NULL AND status <> 'cancelled';

CREATE INDEX IF NOT EXISTS idx_paper_orders_order
  ON erp.paper_orders (order_id) WHERE order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_paper_orders_product
  ON erp.paper_orders (product_id) WHERE product_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_paper_orders_status
  ON erp.paper_orders (status, delivery_date);
CREATE INDEX IF NOT EXISTS idx_paper_orders_supplier
  ON erp.paper_orders (supplier_id) WHERE supplier_id IS NOT NULL;

-- 存量确定性回填：同客户 + 版名归一化与商品名精确相等才补 product_id
UPDATE erp.paper_orders po
SET product_id = p.id
FROM erp.products p
WHERE po.product_id IS NULL
  AND po.customer_id IS NOT NULL
  AND po.plate_name IS NOT NULL
  AND p.customer_id = po.customer_id
  AND p.normalized_name = erp.normalize_product_name(po.plate_name);

-- entity_audit 增 paper_order 实体类型（重建 CHECK，幂等）
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'entity_audit_entity_type_check'
      AND conrelid = 'erp.entity_audit'::regclass
  ) THEN
    ALTER TABLE erp.entity_audit DROP CONSTRAINT entity_audit_entity_type_check;
  END IF;
  ALTER TABLE erp.entity_audit ADD CONSTRAINT entity_audit_entity_type_check
    CHECK (entity_type IN (
      'order', 'sub_contract', 'shipment', 'payment',
      'incoming_invoice', 'tax_rebate', 'tax_rebate_settings',
      'tax_rebate_rate', 'customer', 'supplier', 'product',
      'dictionary', 'order_file', 'quote', 'paper_order'
    )) NOT VALID;
  BEGIN
    ALTER TABLE erp.entity_audit VALIDATE CONSTRAINT entity_audit_entity_type_check;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'entity_audit entity_type 存量存在非法值，保持 NOT VALID；清理后重跑 0055。详情：%', SQLERRM;
  END;
END $$;

-- AI 动作日志增订纸生成/确认类型（查现有约束名后重建，幂等）
DO $$
DECLARE
  v_conname text;
BEGIN
  SELECT conname INTO v_conname
  FROM pg_constraint
  WHERE conrelid = 'erp.ai_action_logs'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%create_paper_order%'
  LIMIT 1;
  IF v_conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE erp.ai_action_logs DROP CONSTRAINT %I', v_conname);
    -- 原清单见 0045；此处以现行全集重建并追加两个新类型
    ALTER TABLE erp.ai_action_logs ADD CONSTRAINT ai_action_logs_action_type_check
      CHECK (action_type IN (
        'create_order', 'advance_order_status', 'create_shipment',
        'record_payment', 'update_order', 'save_dieline_to_order',
        'create_subcontract', 'update_subcontract', 'update_shipment',
        'delete_shipment', 'confirm_invoice', 'update_invoice',
        'copy_order', 'update_tax_rebate', 'convert_quote',
        'create_party', 'update_party', 'archive_party',
        'update_dictionary', 'update_order_file', 'delete_order_file',
        'generate_customs', 'create_paper_order', 'update_paper_order',
        'generate_paper_orders', 'confirm_paper_order'
      )) NOT VALID;
    BEGIN
      ALTER TABLE erp.ai_action_logs VALIDATE CONSTRAINT ai_action_logs_action_type_check;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'ai_action_logs action_type 存量存在清单外值，保持 NOT VALID；清理后重跑 0055。详情：%', SQLERRM;
    END;
  END IF;
END $$;
