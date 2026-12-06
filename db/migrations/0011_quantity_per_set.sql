-- =============================================================================
--  0011 · quantity 语义修正：BOM 中 quantity 表示「单套用量」
--         订单商品套数存入 components.items[].productSets
--
--  规则：
--    - per_set_qty  = (it ->> 'quantity')::int
--    - product_sets = COALESCE((it ->> 'productSets')::int, 1)
--    - bom_total_qty(component) = per_set_qty * product_sets
--
--  影响范围：
--    - orders.total_quantity generated column（依赖 bom_total_quantity）
--    - v_component_allocation 的 bom_quantity/unshipped/unallocated
--    - sub_contract_items / shipment_items 的校验 trigger
--    - v_order_summary.total_shipped_quantity 用“件数总和”，与 total_quantity 同维度
-- =============================================================================

-- ─── 1) total_quantity：改为 SUM(per_set_qty * product_sets) ─────────────────
CREATE OR REPLACE FUNCTION erp.bom_total_quantity(components jsonb)
RETURNS integer
LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(SUM(per_set_qty * product_sets), 0)::int
  FROM (
    SELECT
      COALESCE(NULLIF((it ->> 'quantity') ~ '^\d+$', false)::int, 0) AS _unused, -- keep planner happy
      CASE WHEN (it ->> 'quantity') ~ '^\d+$' THEN (it ->> 'quantity')::int ELSE 0 END AS per_set_qty,
      CASE WHEN (it ->> 'productSets') ~ '^\d+$' THEN (it ->> 'productSets')::int ELSE 1 END AS product_sets
    FROM jsonb_array_elements(COALESCE(components -> 'items', '[]'::jsonb)) AS it
  ) x;
$$;

-- ─── 2) 触发器：拆单分配量 ≤ per_set_qty*product_sets ─────────────────────────
CREATE OR REPLACE FUNCTION erp.check_allocation_within_bom()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
  v_bom_quantity int;
  v_allocated    int;
BEGIN
  SELECT
    (it ->> 'quantity')::int * COALESCE(NULLIF((it ->> 'productSets') ~ '^\d+$', false)::int, 1)
    INTO v_bom_quantity
  FROM erp.orders o,
       jsonb_array_elements(o.components -> 'items') AS it
  WHERE o.id = NEW.order_id
    AND it ->> 'id' = NEW.component_id;

  IF v_bom_quantity IS NULL THEN
    RAISE EXCEPTION 'component_id % 不在订单 % 的 BOM 中', NEW.component_id, NEW.order_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  SELECT COALESCE(SUM(allocated_quantity), 0) + NEW.allocated_quantity
    INTO v_allocated
  FROM erp.sub_contract_items
  WHERE order_id = NEW.order_id
    AND component_id = NEW.component_id
    AND id IS DISTINCT FROM NEW.id;

  IF v_allocated > v_bom_quantity THEN
    RAISE EXCEPTION
      '配件 % 累计分配量 % 超过 BOM 总量 %（订单 %）',
      NEW.component_id, v_allocated, v_bom_quantity, NEW.order_id
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

-- ─── 3) 触发器：发货量 ≤ per_set_qty*product_sets ─────────────────────────────
CREATE OR REPLACE FUNCTION erp.check_shipment_within_bom()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
  v_bom_quantity int;
  v_shipped      int;
BEGIN
  SELECT
    (it ->> 'quantity')::int * COALESCE(NULLIF((it ->> 'productSets') ~ '^\d+$', false)::int, 1)
    INTO v_bom_quantity
  FROM erp.orders o,
       jsonb_array_elements(o.components -> 'items') AS it
  WHERE o.id = NEW.order_id
    AND it ->> 'id' = NEW.component_id;

  IF v_bom_quantity IS NULL THEN
    RAISE EXCEPTION 'component_id % 不在订单 % 的 BOM 中', NEW.component_id, NEW.order_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  SELECT COALESCE(SUM(quantity), 0) + NEW.quantity
    INTO v_shipped
  FROM erp.shipment_items
  WHERE order_id = NEW.order_id
    AND component_id = NEW.component_id
    AND id IS DISTINCT FROM NEW.id;

  IF v_shipped > v_bom_quantity THEN
    RAISE EXCEPTION
      '配件 % 累计发货量 % 超过 BOM 总量 %（订单 %）',
      NEW.component_id, v_shipped, v_bom_quantity, NEW.order_id
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

-- ─── 4) v_component_allocation：BOM 总量改为 per_set_qty*product_sets ─────────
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
  SELECT SUM(allocated_quantity)::int AS allocated
  FROM erp.sub_contract_items
  WHERE order_id = o.id AND component_id = it ->> 'id'
) sa ON TRUE
LEFT JOIN LATERAL (
  SELECT SUM(quantity)::int AS shipped
  FROM erp.shipment_items
  WHERE order_id = o.id AND component_id = it ->> 'id'
) sh ON TRUE;

-- ─── 5) v_order_summary：total_shipped_quantity 用件数总和 ────────────────────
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

