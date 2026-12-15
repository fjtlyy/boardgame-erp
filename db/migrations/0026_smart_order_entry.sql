-- =============================================================================
--  0026 · 智能订单录入：模板/最近值客户维度 + 别名表
--
--  背景：product_templates 与 accessory_last_values 原为全局共享，
--  A 客户的规格会带给 B 客户。本迁移给两者加 customer_id（可空 = 通用），
--  唯一约束改为「通用一份 + 每客户一份」的部分唯一索引，存量数据
--  customer_id 为 NULL，自动成为通用模板，向后兼容。
--  另新建 erp.aliases：客户别名 / 产品别名映射（如「卡组」→「卡牌」），
--  供历史检索展开关键词、一句话录入匹配客户。
--  不依赖 pg_trgm 等扩展，检索走 ILIKE + 分词 + 别名展开，部署更稳妥。
-- =============================================================================

-- ─── 1. product_templates 加客户维度 ─────────────────────────────────────────
ALTER TABLE erp.product_templates
  ADD COLUMN IF NOT EXISTS customer_id uuid REFERENCES erp.customers (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS sets integer,
  ADD COLUMN IF NOT EXISTS source_order_id uuid REFERENCES erp.orders (id) ON DELETE SET NULL;

-- 原 name 全局唯一约束（0009 建表时 citext UNIQUE 的默认约束名）
ALTER TABLE erp.product_templates
  DROP CONSTRAINT IF EXISTS product_templates_name_key;

CREATE UNIQUE INDEX IF NOT EXISTS uq_product_templates_generic_name
  ON erp.product_templates (name)
  WHERE customer_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_product_templates_customer_name
  ON erp.product_templates (customer_id, name)
  WHERE customer_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_product_templates_customer
  ON erp.product_templates (customer_id, last_used_at DESC);

-- ─── 2. accessory_last_values 加客户维度 ─────────────────────────────────────
ALTER TABLE erp.accessory_last_values
  ADD COLUMN IF NOT EXISTS customer_id uuid REFERENCES erp.customers (id) ON DELETE SET NULL;

-- 原主键 accessory_code 改为部分唯一索引（通用一份 + 每客户一份）
ALTER TABLE erp.accessory_last_values
  DROP CONSTRAINT IF EXISTS accessory_last_values_pkey;

CREATE UNIQUE INDEX IF NOT EXISTS uq_accessory_last_values_generic
  ON erp.accessory_last_values (accessory_code)
  WHERE customer_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_accessory_last_values_customer
  ON erp.accessory_last_values (customer_id, accessory_code)
  WHERE customer_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_accessory_last_values_customer
  ON erp.accessory_last_values (customer_id, last_used_at DESC);

-- ─── 3. 别名表 ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS erp.aliases (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        text NOT NULL CHECK (kind IN ('product', 'customer')),
  alias       citext NOT NULL,
  target      text NOT NULL,
  customer_id uuid REFERENCES erp.customers (id) ON DELETE CASCADE,
  usage_count integer NOT NULL DEFAULT 1,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_aliases_updated_at ON erp.aliases;
CREATE TRIGGER trg_aliases_updated_at
  BEFORE UPDATE ON erp.aliases
  FOR EACH ROW EXECUTE FUNCTION erp.set_updated_at();

CREATE UNIQUE INDEX IF NOT EXISTS uq_aliases_generic
  ON erp.aliases (kind, alias)
  WHERE customer_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_aliases_customer
  ON erp.aliases (customer_id, kind, alias)
  WHERE customer_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_aliases_kind_alias
  ON erp.aliases (kind, alias);

-- ─── 4. touch 函数升级（带客户维度；旧两参调用靠默认参数兼容） ───────────────
DROP FUNCTION IF EXISTS erp.product_template_touch(text, jsonb);

CREATE OR REPLACE FUNCTION erp.product_template_touch(
  p_name text,
  p_components jsonb,
  p_customer_id uuid DEFAULT NULL,
  p_sets integer DEFAULT NULL,
  p_source_order_id uuid DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p_name IS NULL OR btrim(p_name) = '' THEN
    RETURN NULL;
  END IF;

  IF p_customer_id IS NULL THEN
    INSERT INTO erp.product_templates (name, components, sets, source_order_id, usage_count, last_used_at)
    VALUES (btrim(p_name), COALESCE(p_components, '[]'::jsonb), p_sets, p_source_order_id, 1, now())
    ON CONFLICT (name) WHERE customer_id IS NULL DO UPDATE
      SET components      = EXCLUDED.components,
          sets            = COALESCE(EXCLUDED.sets, erp.product_templates.sets),
          source_order_id = COALESCE(EXCLUDED.source_order_id, erp.product_templates.source_order_id),
          usage_count     = erp.product_templates.usage_count + 1,
          last_used_at    = now()
    RETURNING id INTO v_id;
  ELSE
    INSERT INTO erp.product_templates (name, components, customer_id, sets, source_order_id, usage_count, last_used_at)
    VALUES (btrim(p_name), COALESCE(p_components, '[]'::jsonb), p_customer_id, p_sets, p_source_order_id, 1, now())
    ON CONFLICT (customer_id, name) WHERE customer_id IS NOT NULL DO UPDATE
      SET components      = EXCLUDED.components,
          sets            = COALESCE(EXCLUDED.sets, erp.product_templates.sets),
          source_order_id = COALESCE(EXCLUDED.source_order_id, erp.product_templates.source_order_id),
          usage_count     = erp.product_templates.usage_count + 1,
          last_used_at    = now()
    RETURNING id INTO v_id;
  END IF;

  RETURN v_id;
END;
$$;

DROP FUNCTION IF EXISTS erp.accessory_last_values_touch(text, jsonb);

CREATE OR REPLACE FUNCTION erp.accessory_last_values_touch(
  p_code text,
  p_values jsonb,
  p_customer_id uuid DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_code IS NULL OR btrim(p_code) = '' THEN
    RETURN;
  END IF;

  IF p_customer_id IS NULL THEN
    INSERT INTO erp.accessory_last_values (accessory_code, values, usage_count, last_used_at)
    VALUES (btrim(p_code), COALESCE(p_values, '{}'::jsonb), 1, now())
    ON CONFLICT (accessory_code) WHERE customer_id IS NULL DO UPDATE
      SET values       = EXCLUDED.values,
          usage_count  = erp.accessory_last_values.usage_count + 1,
          last_used_at = now();
  ELSE
    INSERT INTO erp.accessory_last_values (accessory_code, values, customer_id, usage_count, last_used_at)
    VALUES (btrim(p_code), COALESCE(p_values, '{}'::jsonb), p_customer_id, 1, now())
    ON CONFLICT (customer_id, accessory_code) WHERE customer_id IS NOT NULL DO UPDATE
      SET values       = EXCLUDED.values,
          usage_count  = erp.accessory_last_values.usage_count + 1,
          last_used_at = now();
  END IF;
END;
$$;
