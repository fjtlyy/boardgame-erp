-- =============================================================================
--  0015 · 订单「套数」指标：bom_total_sets / shipped_total_sets + v_order_summary
-- =============================================================================

-- 订单总套数：每个商品组（或散件组）取 productSets 的最大值后求和
CREATE OR REPLACE FUNCTION erp.bom_total_sets(components jsonb)
RETURNS integer
LANGUAGE sql IMMUTABLE AS $$
  WITH items AS (
    SELECT
      COALESCE(NULLIF(btrim(it ->> 'productGroup'), ''), '__solo__:' || (it ->> 'id')) AS group_key,
      CASE WHEN (it ->> 'productSets') ~ '^\d+$' THEN (it ->> 'productSets')::int ELSE 1 END AS product_sets
    FROM jsonb_array_elements(COALESCE(components -> 'items', '[]'::jsonb)) AS it
  ),
  per_group AS (
    SELECT group_key, MAX(product_sets) AS sets_in_group
    FROM items
    GROUP BY group_key
  )
  SELECT COALESCE(SUM(sets_in_group), 0)::int FROM per_group
$$;

-- 已发货套数：按商品组对「件数 / 单套用量」取整后取 MIN，再跨组求和
CREATE OR REPLACE FUNCTION erp.shipped_total_sets(p_order_id uuid)
RETURNS integer
LANGUAGE sql STABLE AS $$
  WITH per_component AS (
    SELECT si.component_id, SUM(si.quantity)::int AS shipped_pieces
    FROM erp.shipment_items si
    WHERE si.order_id = p_order_id
    GROUP BY si.component_id
  ),
  bom AS (
    SELECT it ->> 'id' AS component_id,
           CASE WHEN (it ->> 'quantity') ~ '^\d+$' THEN (it ->> 'quantity')::int ELSE 0 END AS per_set_qty,
           COALESCE(NULLIF(btrim(it ->> 'productGroup'), ''), '__solo__:' || (it ->> 'id')) AS group_key
    FROM erp.orders o,
         jsonb_array_elements(COALESCE(o.components -> 'items', '[]'::jsonb)) AS it
    WHERE o.id = p_order_id
  ),
  joined AS (
    SELECT b.group_key,
           CASE
             WHEN b.per_set_qty <= 0 THEN 0
             ELSE FLOOR(COALESCE(pc.shipped_pieces, 0)::numeric / b.per_set_qty)::int
           END AS sets_from_component
    FROM bom b
    LEFT JOIN per_component pc ON pc.component_id = b.component_id
  ),
  per_group AS (
    SELECT group_key, MIN(sets_from_component) AS sets_shipped_in_group
    FROM joined
    GROUP BY group_key
  )
  SELECT COALESCE(SUM(sets_shipped_in_group), 0)::int FROM per_group
$$;

DROP VIEW IF EXISTS erp.v_order_summary CASCADE;

CREATE VIEW erp.v_order_summary AS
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
  COALESCE(sc.delivered, 0)     AS sub_contracts_delivered,
  COALESCE(sh_cnt.cnt, 0)       AS shipment_count,
  COALESCE(sh_qty.shipped_qty, 0) AS total_shipped_quantity,
  erp.bom_total_sets(o.components) AS total_sets,
  erp.shipped_total_sets(o.id)     AS shipped_sets,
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
) sh_cnt ON TRUE
LEFT JOIN LATERAL (
  SELECT COALESCE(SUM(si.quantity), 0)::int AS shipped_qty
  FROM erp.shipment_items si WHERE si.order_id = o.id
) sh_qty ON TRUE;
