-- =============================================================================
--  0012 · 修复 productSets 解析：触发器/函数应正确读取 components.items[].productSets
-- =============================================================================

-- ─── bom_total_quantity：SUM(per_set_qty * product_sets) ─────────────────────
CREATE OR REPLACE FUNCTION erp.bom_total_quantity(components jsonb)
RETURNS integer
LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(SUM(per_set_qty * product_sets), 0)::int
  FROM (
    SELECT
      CASE WHEN (it ->> 'quantity') ~ '^\d+$' THEN (it ->> 'quantity')::int ELSE 0 END AS per_set_qty,
      CASE WHEN (it ->> 'productSets') ~ '^\d+$' THEN (it ->> 'productSets')::int ELSE 1 END AS product_sets
    FROM jsonb_array_elements(COALESCE(components -> 'items', '[]'::jsonb)) AS it
  ) x;
$$;

-- ─── 拆单 trigger：分配量 ≤ per_set_qty*product_sets ──────────────────────────
CREATE OR REPLACE FUNCTION erp.check_allocation_within_bom()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
  v_bom_quantity int;
  v_allocated    int;
BEGIN
  SELECT
    (CASE WHEN (it ->> 'quantity') ~ '^\d+$' THEN (it ->> 'quantity')::int ELSE 0 END)
    * (CASE WHEN (it ->> 'productSets') ~ '^\d+$' THEN (it ->> 'productSets')::int ELSE 1 END)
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

-- ─── 发货 trigger：发货量 ≤ per_set_qty*product_sets ──────────────────────────
CREATE OR REPLACE FUNCTION erp.check_shipment_within_bom()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
  v_bom_quantity int;
  v_shipped      int;
BEGIN
  SELECT
    (CASE WHEN (it ->> 'quantity') ~ '^\d+$' THEN (it ->> 'quantity')::int ELSE 0 END)
    * (CASE WHEN (it ->> 'productSets') ~ '^\d+$' THEN (it ->> 'productSets')::int ELSE 1 END)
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

