-- =============================================================================
--  0006 · Views & helper functions for reporting
-- =============================================================================

-- ─── 订单摘要：含拆单 / 发货数量、子合同状态聚合 ────────────────────────────
CREATE OR REPLACE VIEW erp.v_order_summary AS
SELECT
  o.id,
  o.code,
  o.title,
  o.status,
  o.customer_id,
  c.code  AS customer_code,
  c.name  AS customer_name,
  o.total_quantity,
  o.item_count,
  o.currency,
  o.total_amount,
  o.expected_ship_date,
  COALESCE(sc.cnt, 0)             AS sub_contract_count,
  COALESCE(sc.delivered, 0)       AS sub_contracts_delivered,
  COALESCE(sh.cnt, 0)             AS shipment_count,
  COALESCE(sh.shipped_qty, 0)     AS total_shipped_quantity,
  o.created_at,
  o.updated_at
FROM erp.orders o
LEFT JOIN erp.customers c ON c.id = o.customer_id
LEFT JOIN LATERAL (
  SELECT COUNT(*)::int AS cnt,
         COUNT(*) FILTER (WHERE status = 'delivered')::int AS delivered
  FROM erp.sub_contracts WHERE order_id = o.id
) sc ON TRUE
LEFT JOIN LATERAL (
  SELECT COUNT(*)::int AS cnt,
         COALESCE(SUM(si.quantity), 0)::int AS shipped_qty
  FROM erp.shipments s
  LEFT JOIN erp.shipment_items si ON si.shipment_id = s.id
  WHERE s.order_id = o.id
) sh ON TRUE;

-- ─── 配件分配视图：每个 component 的总量 / 已分配 / 已发货 ───────────────────
CREATE OR REPLACE VIEW erp.v_component_allocation AS
SELECT
  o.id            AS order_id,
  o.code          AS order_code,
  it ->> 'id'     AS component_id,
  it ->> 'type'   AS component_type,
  it ->> 'alias'  AS alias,
  COALESCE((it ->> 'quantity')::int, 0)         AS bom_quantity,
  COALESCE(sa.allocated, 0)                     AS allocated_quantity,
  COALESCE(sh.shipped, 0)                       AS shipped_quantity,
  COALESCE((it ->> 'quantity')::int, 0)
    - COALESCE(sa.allocated, 0)                 AS unallocated_quantity,
  COALESCE((it ->> 'quantity')::int, 0)
    - COALESCE(sh.shipped, 0)                   AS unshipped_quantity
FROM erp.orders o
CROSS JOIN LATERAL jsonb_array_elements(o.components -> 'items') AS it
LEFT JOIN LATERAL (
  SELECT SUM(allocated_quantity)::int AS allocated
  FROM erp.sub_contract_items
  WHERE order_id = o.id AND component_id = it ->> 'id'
) sa ON TRUE
LEFT JOIN LATERAL (
  SELECT SUM(quantity)::int AS shipped
  FROM erp.shipment_items
  WHERE order_id = o.id AND component_id = it ->> 'id'
) sh ON TRUE;
