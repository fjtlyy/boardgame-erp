-- =============================================================================
--  0052 · 性能索引（数据库审计第 6 批）
--  配合：订单服务端分页稳定排序、AI 历史按客户+商品名定向查、
--  AR/AP 全量聚合、缺文件批量查。全部 IF NOT EXISTS，可重跑。
-- =============================================================================

-- 订单列表分页：created_at DESC, id DESC 稳定排序 + 状态/客户筛选
CREATE INDEX IF NOT EXISTS idx_orders_created_id
  ON erp.orders (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_orders_customer_created
  ON erp.orders (customer_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_orders_status_created
  ON erp.orders (status, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_orders_status_ship_date
  ON erp.orders (status, expected_ship_date)
  WHERE expected_ship_date IS NOT NULL;

-- AI 历史定向查：客户维度已由上覆盖；商品名在 JSONB 内，GIN 已有
-- （idx_orders_components_gin），此处补标题/PO 的 trigram 不可用时不强加扩展。

-- AR/AP 全量聚合与列表
CREATE INDEX IF NOT EXISTS idx_sub_contracts_supplier_created
  ON erp.sub_contracts (supplier_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_sub_contracts_status_delivery
  ON erp.sub_contracts (status, expected_delivery)
  WHERE expected_delivery IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_incoming_invoices_supplier_date
  ON erp.incoming_invoices (supplier_id, invoice_date DESC, id DESC)
  WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_payments_paid_created
  ON erp.payments (paid_on DESC, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_payments_customer_paid
  ON erp.payments (customer_id, paid_on DESC) WHERE customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payments_supplier_paid
  ON erp.payments (supplier_id, paid_on DESC) WHERE supplier_id IS NOT NULL;

-- 发货异常/延误筛选与缺文件批量查
CREATE INDEX IF NOT EXISTS idx_shipments_status_arrival
  ON erp.shipments (status, estimated_arrival)
  WHERE estimated_arrival IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_order_files_order_current_category
  ON erp.order_files (order_id, category)
  WHERE is_current AND deleted_at IS NULL;

-- 商品库定向查（客户+归一化名唯一约束已覆盖精确查，补活跃最近使用）
CREATE INDEX IF NOT EXISTS idx_products_customer_active_used
  ON erp.products (customer_id, last_used_at DESC)
  WHERE active;
