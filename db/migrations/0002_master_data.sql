-- =============================================================================
--  0002 · Master data: customers, suppliers, dictionary
-- =============================================================================

-- ─── 客户 ────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS erp.customers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            citext UNIQUE NOT NULL,
  name            text   NOT NULL,
  contact_person  text,
  phone           text,
  email           citext,
  country         text,
  billing_address jsonb  NOT NULL DEFAULT '{}'::jsonb,
  notes           text,
  organization_id uuid,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_customers_name ON erp.customers (name);

DROP TRIGGER IF EXISTS trg_customers_updated_at ON erp.customers;
CREATE TRIGGER trg_customers_updated_at
  BEFORE UPDATE ON erp.customers
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

-- ─── 供应商 ──────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS erp.suppliers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code            citext UNIQUE NOT NULL,
  name            text   NOT NULL,
  category        erp.supplier_category NOT NULL DEFAULT 'other',
  contact_person  text,
  phone           text,
  email           citext,
  country         text,
  address         jsonb  NOT NULL DEFAULT '{}'::jsonb,
  capabilities    text[] NOT NULL DEFAULT ARRAY[]::text[],   -- 能力标签：印刷/烫金/塑封…
  rating          smallint CHECK (rating BETWEEN 1 AND 5),
  notes           text,
  active          boolean NOT NULL DEFAULT true,
  organization_id uuid,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_suppliers_category ON erp.suppliers (category);
CREATE INDEX IF NOT EXISTS idx_suppliers_capabilities ON erp.suppliers USING gin (capabilities);
CREATE INDEX IF NOT EXISTS idx_suppliers_active ON erp.suppliers (active) WHERE active;

DROP TRIGGER IF EXISTS trg_suppliers_updated_at ON erp.suppliers;
CREATE TRIGGER trg_suppliers_updated_at
  BEFORE UPDATE ON erp.suppliers
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

-- ─── 智能字典（datalist 自学习）──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS erp.dictionary (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- group 是 PG 保留字，列名加引号或换名；这里用 group_key
  group_key       citext NOT NULL,            -- e.g. 'card.paperType' / 'box.finish'
  value           citext NOT NULL,            -- 实际取值
  label           text,                       -- 可选展示名（多语言场景）
  usage_count     integer NOT NULL DEFAULT 1, -- 用过的次数（自学习排序）
  created_by      uuid,
  organization_id uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_used_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (group_key, value)
);

CREATE INDEX IF NOT EXISTS idx_dictionary_group_value
  ON erp.dictionary (group_key, value);
CREATE INDEX IF NOT EXISTS idx_dictionary_group_usage
  ON erp.dictionary (group_key, usage_count DESC, last_used_at DESC);

-- ─── upsert helper：保存合同时一并 upsert 字典项 ─────────────────────────────
CREATE OR REPLACE FUNCTION erp.dictionary_touch(
  p_group  text,
  p_value  text,
  p_user   uuid DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_value IS NULL OR btrim(p_value) = '' THEN RETURN; END IF;

  INSERT INTO erp.dictionary (group_key, value, created_by)
  VALUES (p_group, btrim(p_value), p_user)
  ON CONFLICT (group_key, value) DO UPDATE
    SET usage_count  = erp.dictionary.usage_count + 1,
        last_used_at = now();
END;
$$;
