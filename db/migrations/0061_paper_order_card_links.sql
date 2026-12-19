-- 0061 订纸工单多卡关联：一张工单可关联多张卡牌（可跨订单/多游戏）。
-- 关联表一对多；paper_orders.order_id/component_id 保留为主关联兼容列。
-- 同一订单同一卡牌部件至多被一张未取消工单占用（关联表唯一 + 取消时删关联）。
-- 存量主关联回填进关联表。幂等可重跑。

CREATE TABLE IF NOT EXISTS erp.paper_order_card_links (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  paper_order_id  uuid NOT NULL REFERENCES erp.paper_orders(id) ON DELETE CASCADE,
  order_id        uuid NOT NULL REFERENCES erp.orders(id) ON DELETE CASCADE,
  order_line_id   uuid NOT NULL REFERENCES erp.order_lines(id) ON DELETE CASCADE,
  product_id      uuid REFERENCES erp.products(id) ON DELETE SET NULL,
  component_id    text NOT NULL,
  customer_id     uuid REFERENCES erp.customers(id) ON DELETE SET NULL,
  is_primary      boolean NOT NULL DEFAULT false,
  created_by      uuid REFERENCES erp.users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (paper_order_id, order_id, component_id)
);

-- 防重：同一订单同一卡牌部件只能被一张工单关联（取消工单时服务端删除其关联行释放占用）
CREATE UNIQUE INDEX IF NOT EXISTS uq_paper_order_card_links_component
  ON erp.paper_order_card_links (order_id, component_id);

CREATE INDEX IF NOT EXISTS idx_paper_order_card_links_paper
  ON erp.paper_order_card_links (paper_order_id);

-- 存量回填：未取消优先，同一部件只回填一张
INSERT INTO erp.paper_order_card_links
  (paper_order_id, order_id, order_line_id, product_id, component_id, customer_id, is_primary)
SELECT DISTINCT ON (po.order_id, po.component_id)
  po.id, po.order_id, po.order_line_id, po.product_id, po.component_id,
  po.customer_id, true
FROM erp.paper_orders po
WHERE po.order_id IS NOT NULL AND po.component_id IS NOT NULL
  AND po.order_line_id IS NOT NULL AND po.status <> 'cancelled'
ORDER BY po.order_id, po.component_id, po.created_at DESC
ON CONFLICT DO NOTHING;
