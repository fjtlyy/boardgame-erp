-- =============================================================================
--  0005 · Shipments (分批发货：1 个订单 → N 个发货批次，各自地址 / 物流号 / 数量)
-- =============================================================================

CREATE TABLE IF NOT EXISTS erp.shipments (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                citext UNIQUE NOT NULL,
  order_id            uuid NOT NULL REFERENCES erp.orders (id) ON DELETE CASCADE,
  batch_no            smallint NOT NULL,                     -- 同一订单内的批次号 (1,2,3…)
  status              erp.shipment_status NOT NULL DEFAULT 'planned',

  -- 物流
  carrier             text,
  tracking_no         text,
  ship_date           date,
  estimated_arrival   date,
  delivered_at        timestamptz,

  -- 收件地址 (jsonb：{country, state, city, line1, line2, zip, recipient, phone})
  ship_address        jsonb NOT NULL,

  notes               text,
  organization_id     uuid,
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),

  UNIQUE (order_id, batch_no),
  CONSTRAINT ship_address_is_object CHECK (jsonb_typeof(ship_address) = 'object')
);

CREATE INDEX IF NOT EXISTS idx_shipments_order   ON erp.shipments (order_id);
CREATE INDEX IF NOT EXISTS idx_shipments_status  ON erp.shipments (status);
CREATE INDEX IF NOT EXISTS idx_shipments_tracking ON erp.shipments (tracking_no);

DROP TRIGGER IF EXISTS trg_shipments_updated_at ON erp.shipments;
CREATE TRIGGER trg_shipments_updated_at
  BEFORE UPDATE ON erp.shipments
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

-- batch_no + code 自动生成
CREATE OR REPLACE FUNCTION erp.shipments_defaults()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
  v_order_code text;
BEGIN
  IF NEW.batch_no IS NULL OR NEW.batch_no = 0 THEN
    SELECT COALESCE(MAX(batch_no), 0) + 1
      INTO NEW.batch_no
    FROM erp.shipments WHERE order_id = NEW.order_id;
  END IF;

  IF NEW.code IS NULL OR btrim(NEW.code) = '' THEN
    SELECT code INTO v_order_code FROM erp.orders WHERE id = NEW.order_id;
    NEW.code := format('SHIP-%s-%s', v_order_code, lpad(NEW.batch_no::text, 2, '0'));
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_shipments_defaults ON erp.shipments;
CREATE TRIGGER trg_shipments_defaults
  BEFORE INSERT ON erp.shipments
  FOR EACH ROW EXECUTE FUNCTION erp.shipments_defaults();

-- ─── shipment_items：每行 = 该批次中某个配件发了多少 ────────────────────────
CREATE TABLE IF NOT EXISTS erp.shipment_items (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shipment_id         uuid NOT NULL REFERENCES erp.shipments (id) ON DELETE CASCADE,
  order_id            uuid NOT NULL REFERENCES erp.orders (id) ON DELETE CASCADE,
  component_id        text NOT NULL,                          -- 引用 orders.components.items[].id
  quantity            integer NOT NULL CHECK (quantity > 0),
  notes               text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shipment_id, component_id)
);

CREATE INDEX IF NOT EXISTS idx_shipment_items_order
  ON erp.shipment_items (order_id);
CREATE INDEX IF NOT EXISTS idx_shipment_items_component
  ON erp.shipment_items (component_id);

-- ─── 校验 trigger：每个配件累计已发货 ≤ BOM 中该配件 quantity ────────────────
CREATE OR REPLACE FUNCTION erp.check_shipment_within_bom()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
  v_bom_quantity int;
  v_shipped      int;
BEGIN
  SELECT (it ->> 'quantity')::int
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

DROP TRIGGER IF EXISTS trg_check_shipment ON erp.shipment_items;
CREATE TRIGGER trg_check_shipment
  BEFORE INSERT OR UPDATE ON erp.shipment_items
  FOR EACH ROW EXECUTE FUNCTION erp.check_shipment_within_bom();
