-- =============================================================================
--  0010 · 商品维度的"已发货套数"统一函数 + v_order_summary.total_shipped_quantity
--         对齐到该函数（不再是 sum(shipment_items.quantity)）
--
--  动机：发货时一个商品的套数会 fan-out 到该商品下每个配件的 shipment_item，
--        因此简单 SUM(quantity) 会把 N 套 × M 个配件 累加成 N*M。订单
--        total_quantity 已经按 productGroup 取套数，已发货也必须对齐，否则
--        状态推进 / UI 进度都会出错。
-- =============================================================================

CREATE OR REPLACE FUNCTION erp.shipped_total_quantity(p_order_id uuid)
RETURNS integer
LANGUAGE sql STABLE AS $$
  WITH per_component AS (
    SELECT si.component_id, SUM(si.quantity)::int AS qty
    FROM erp.shipment_items si
    WHERE si.order_id = p_order_id
    GROUP BY si.component_id
  ),
  with_group AS (
    -- 把 component 与 BOM 中对应的 productGroup 关联
    SELECT pc.qty,
           COALESCE(it ->> 'productGroup', '__solo__:' || ord::text) AS group_key
    FROM per_component pc
    JOIN erp.orders o ON o.id = p_order_id
    JOIN LATERAL jsonb_array_elements(COALESCE(o.components -> 'items', '[]'::jsonb))
         WITH ORDINALITY AS t(it, ord)
      ON it ->> 'id' = pc.component_id
  )
  SELECT COALESCE(SUM(g.qty), 0)::int FROM (
    -- 每个商品组取一份"已发货套数"代表（同 group 内各配件应一致）
    SELECT MAX(qty) AS qty FROM with_group GROUP BY group_key
  ) g
$$;

-- ─── 重建订单摘要视图，让 total_shipped_quantity 用商品维度 ──────────────────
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
  COALESCE(sc.cnt, 0)              AS sub_contract_count,
  COALESCE(sc.delivered, 0)        AS sub_contracts_delivered,
  COALESCE(sh.cnt, 0)              AS shipment_count,
  erp.shipped_total_quantity(o.id) AS total_shipped_quantity,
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
  SELECT COUNT(*)::int AS cnt
  FROM erp.shipments s WHERE s.order_id = o.id
) sh ON TRUE;
