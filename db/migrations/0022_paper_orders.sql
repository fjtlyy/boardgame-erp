-- =============================================================================
--  0022 · Paper orders (订纸工单) + paper types + customer prefix rules
-- =============================================================================

-- ─── 纸张类型（来自 MySQL paper_type）────────────────────────────────────────
CREATE TABLE IF NOT EXISTS erp.paper_types (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  weight_gsm    numeric(10, 2),
  thickness_mm  numeric(10, 4),
  legacy_id     int UNIQUE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT paper_types_name_weight_unique UNIQUE (name, weight_gsm)
);

CREATE INDEX IF NOT EXISTS idx_paper_types_name ON erp.paper_types (name);

DROP TRIGGER IF EXISTS trg_paper_types_updated_at ON erp.paper_types;
CREATE TRIGGER trg_paper_types_updated_at
  BEFORE UPDATE ON erp.paper_types
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

-- ─── 版号前缀 → 客户 ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS erp.paper_customer_prefix_rules (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  prefix      citext NOT NULL,
  customer_id uuid NOT NULL REFERENCES erp.customers (id) ON DELETE CASCADE,
  priority    int NOT NULL DEFAULT 0,
  notes       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT paper_customer_prefix_rules_prefix_unique UNIQUE (prefix)
);

CREATE INDEX IF NOT EXISTS idx_paper_prefix_rules_customer
  ON erp.paper_customer_prefix_rules (customer_id);

DROP TRIGGER IF EXISTS trg_paper_prefix_rules_updated_at ON erp.paper_customer_prefix_rules;
CREATE TRIGGER trg_paper_prefix_rules_updated_at
  BEFORE UPDATE ON erp.paper_customer_prefix_rules
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

-- ─── 订纸工单 ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS erp.paper_orders (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                citext UNIQUE NOT NULL,
  plate_name          text,
  front_plates        int,
  back_plates         int,
  paper_name          text,
  paper_weight_gsm    int,
  sheet_size          text,
  cut_size            text,
  imposition          int,
  print_quantity      text,
  waste_quantity      text,
  color_count         int,
  delivery_date       date,
  surface_treatment   text,
  reference_sample    text,
  order_date          date,
  paper_total         int,
  thickness_note      text,
  customer_id         uuid REFERENCES erp.customers (id) ON DELETE SET NULL,
  customer_match_rule text,
  legacy_seq          int UNIQUE,
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_paper_orders_code ON erp.paper_orders (code);
CREATE INDEX IF NOT EXISTS idx_paper_orders_plate_name ON erp.paper_orders (plate_name);
CREATE INDEX IF NOT EXISTS idx_paper_orders_order_date ON erp.paper_orders (order_date DESC);
CREATE INDEX IF NOT EXISTS idx_paper_orders_customer ON erp.paper_orders (customer_id);
CREATE INDEX IF NOT EXISTS idx_paper_orders_delivery ON erp.paper_orders (delivery_date);

DROP TRIGGER IF EXISTS trg_paper_orders_updated_at ON erp.paper_orders;
CREATE TRIGGER trg_paper_orders_updated_at
  BEFORE UPDATE ON erp.paper_orders
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

-- 编号格式 YYYYMMDD-N，由应用层按当日已有最大序号 +1 生成
