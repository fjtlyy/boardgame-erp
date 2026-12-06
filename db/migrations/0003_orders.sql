-- =============================================================================
--  0003 · Orders (主订单 + components JSONB BOM)
-- =============================================================================

CREATE TABLE IF NOT EXISTS erp.orders (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                citext UNIQUE NOT NULL,                 -- 订单号 e.g. ORD-2026-0001
  customer_id         uuid NOT NULL REFERENCES erp.customers (id) ON DELETE RESTRICT,
  title               text NOT NULL,                          -- 订单/项目名
  status              erp.order_status NOT NULL DEFAULT 'draft',

  -- 核心 BOM：{ items: [ { id, type, alias, values, quantity, supplierId } ] }
  components          jsonb NOT NULL DEFAULT '{"items":[]}'::jsonb,

  -- 汇总 generated columns（高频查询字段从 JSONB 抽出，可索引）
  total_quantity      integer GENERATED ALWAYS AS (erp.bom_total_quantity(components)) STORED,
  item_count          integer GENERATED ALWAYS AS (erp.bom_item_count(components))    STORED,
  component_ids       text[]  GENERATED ALWAYS AS (erp.bom_component_ids(components)) STORED,

  -- 商务字段
  po_number           text,                                   -- 客户的 PO
  currency            text NOT NULL DEFAULT 'USD' CHECK (length(currency) = 3),
  total_amount        numeric(14, 2),
  expected_ship_date  date,
  notes               text,

  organization_id     uuid,
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT components_is_object CHECK (jsonb_typeof(components) = 'object'),
  CONSTRAINT components_items_is_array
    CHECK (jsonb_typeof(components -> 'items') = 'array')
);

CREATE INDEX IF NOT EXISTS idx_orders_customer        ON erp.orders (customer_id);
CREATE INDEX IF NOT EXISTS idx_orders_status          ON erp.orders (status);
CREATE INDEX IF NOT EXISTS idx_orders_created_at      ON erp.orders (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_components_gin  ON erp.orders USING gin (components jsonb_path_ops);
CREATE INDEX IF NOT EXISTS idx_orders_component_ids   ON erp.orders USING gin (component_ids);

DROP TRIGGER IF EXISTS trg_orders_updated_at ON erp.orders;
CREATE TRIGGER trg_orders_updated_at
  BEFORE UPDATE ON erp.orders
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

-- ─── 订单号自动生成（如果调用方没传 code） ──────────────────────────────────
CREATE SEQUENCE IF NOT EXISTS erp.orders_code_seq;

CREATE OR REPLACE FUNCTION erp.next_order_code()
RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_year text := to_char(now(), 'YYYY');
  v_seq  bigint;
BEGIN
  v_seq := nextval('erp.orders_code_seq');
  RETURN format('ORD-%s-%s', v_year, lpad(v_seq::text, 4, '0'));
END;
$$;

CREATE OR REPLACE FUNCTION erp.orders_default_code()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.code IS NULL OR btrim(NEW.code) = '' THEN
    NEW.code := erp.next_order_code();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_orders_default_code ON erp.orders;
CREATE TRIGGER trg_orders_default_code
  BEFORE INSERT ON erp.orders
  FOR EACH ROW EXECUTE FUNCTION erp.orders_default_code();
