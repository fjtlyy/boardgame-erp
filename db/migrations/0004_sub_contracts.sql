-- =============================================================================
--  0004 · Sub-contracts (1 → N 拆单)
--
--   一个 Order 可拆出多个 sub_contracts（按 供应商 × 工艺 维度切分）。
--   sub_contract_items 持有指向 orders.components.items[].id 的引用 + 分配数量。
-- =============================================================================

CREATE TABLE IF NOT EXISTS erp.sub_contracts (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code                citext UNIQUE NOT NULL,
  order_id            uuid NOT NULL REFERENCES erp.orders (id) ON DELETE CASCADE,
  supplier_id         uuid NOT NULL REFERENCES erp.suppliers (id) ON DELETE RESTRICT,
  status              erp.subcontract_status NOT NULL DEFAULT 'draft',

  -- 商务字段
  amount              numeric(14, 2),
  currency            text NOT NULL DEFAULT 'USD' CHECK (length(currency) = 3),
  expected_delivery   date,
  delivered_at        timestamptz,
  notes               text,

  organization_id     uuid,
  created_by          uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sub_contracts_order    ON erp.sub_contracts (order_id);
CREATE INDEX IF NOT EXISTS idx_sub_contracts_supplier ON erp.sub_contracts (supplier_id);
CREATE INDEX IF NOT EXISTS idx_sub_contracts_status   ON erp.sub_contracts (status);

DROP TRIGGER IF EXISTS trg_sub_contracts_updated_at ON erp.sub_contracts;
CREATE TRIGGER trg_sub_contracts_updated_at
  BEFORE UPDATE ON erp.sub_contracts
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

-- 自动生成 SUB 子合同号：SUB-<order_code>-<seq:02>
CREATE OR REPLACE FUNCTION erp.sub_contracts_default_code()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
  v_order_code text;
  v_seq        int;
BEGIN
  IF NEW.code IS NULL OR btrim(NEW.code) = '' THEN
    SELECT code INTO v_order_code FROM erp.orders WHERE id = NEW.order_id;
    SELECT COUNT(*) + 1 INTO v_seq FROM erp.sub_contracts WHERE order_id = NEW.order_id;
    NEW.code := format('SUB-%s-%s', v_order_code, lpad(v_seq::text, 2, '0'));
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sub_contracts_default_code ON erp.sub_contracts;
CREATE TRIGGER trg_sub_contracts_default_code
  BEFORE INSERT ON erp.sub_contracts
  FOR EACH ROW EXECUTE FUNCTION erp.sub_contracts_default_code();

-- ─── sub_contract_items：每行 = 一个配件分配到该子合同 ──────────────────────
CREATE TABLE IF NOT EXISTS erp.sub_contract_items (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sub_contract_id     uuid NOT NULL REFERENCES erp.sub_contracts (id) ON DELETE CASCADE,
  -- 指向 orders.components.items[].id 的字符串 id（不强制 FK，因为目标在 JSONB 内）
  component_id        text NOT NULL,
  -- 冗余 order_id 便于直接查询 / 校验
  order_id            uuid NOT NULL REFERENCES erp.orders (id) ON DELETE CASCADE,
  -- 分配的数量（必须 ≤ BOM 中该配件的总数量）
  allocated_quantity  integer NOT NULL CHECK (allocated_quantity > 0),
  -- 工艺/规格备注（特定子合同对该配件的特殊要求）
  notes               text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (sub_contract_id, component_id)
);

CREATE INDEX IF NOT EXISTS idx_sub_contract_items_order
  ON erp.sub_contract_items (order_id);
CREATE INDEX IF NOT EXISTS idx_sub_contract_items_component
  ON erp.sub_contract_items (component_id);

-- ─── 校验 trigger：每个配件已分配总量 ≤ BOM 中该配件 quantity ────────────────
CREATE OR REPLACE FUNCTION erp.check_allocation_within_bom()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
DECLARE
  v_bom_quantity int;
  v_allocated    int;
BEGIN
  -- 从 orders.components 中取该 component_id 的 quantity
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

  -- 求"含本次"的累计分配量
  SELECT COALESCE(SUM(allocated_quantity), 0) + NEW.allocated_quantity
    INTO v_allocated
  FROM erp.sub_contract_items
  WHERE order_id = NEW.order_id
    AND component_id = NEW.component_id
    AND id IS DISTINCT FROM NEW.id;     -- UPDATE 时排除自己

  IF v_allocated > v_bom_quantity THEN
    RAISE EXCEPTION
      '配件 % 累计分配量 % 超过 BOM 总量 %（订单 %）',
      NEW.component_id, v_allocated, v_bom_quantity, NEW.order_id
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_check_allocation ON erp.sub_contract_items;
CREATE TRIGGER trg_check_allocation
  BEFORE INSERT OR UPDATE ON erp.sub_contract_items
  FOR EACH ROW EXECUTE FUNCTION erp.check_allocation_within_bom();
