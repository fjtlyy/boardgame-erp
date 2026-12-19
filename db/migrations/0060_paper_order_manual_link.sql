-- 0060 订纸工单手动关联订单：source 增加 manual_link。
-- 手动关联只补 order/order_line/product/component/customer 指针，
-- 不改数量/金额/纸规；关联历史记 generation_basis.manualLinkHistory
-- 与 entity_audit，解除关联后历史保留。幂等可重跑。

DO $$
BEGIN
  ALTER TABLE erp.paper_orders DROP CONSTRAINT IF EXISTS paper_orders_source_check;
  ALTER TABLE erp.paper_orders ADD CONSTRAINT paper_orders_source_check
    CHECK (source IN ('history', 'cost_calc', 'manual', 'legacy', 'manual_link'))
    NOT VALID;
  BEGIN
    ALTER TABLE erp.paper_orders VALIDATE CONSTRAINT paper_orders_source_check;
  EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE '订纸工单 source 存量存在非法值，保持 NOT VALID；清理后重跑 0060。详情：%', SQLERRM;
  END;
END $$;

-- 未关联清单查询（手动关联入口计数/筛选）
CREATE INDEX IF NOT EXISTS idx_paper_orders_unlinked
  ON erp.paper_orders (status, created_at DESC)
  WHERE order_id IS NULL AND status <> 'cancelled';
